#!/usr/bin/env bash
# Reproduce the shipped module with Emscripten 4.0.23, Python 3 and GNU make.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
base=$(cd "$src/.." && pwd)
work=$(mkdir -p "$1" && cd "$1" && pwd)
cd "$work"
mkdir -p prefix obj
prefix="$work/prefix"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export CPPFLAGS="-I$prefix/include"
export LDFLAGS="-L$prefix/lib"
export CFLAGS="-O3 -msimd128"
export CXXFLAGS="-O3 -msimd128 -fexceptions"
jobs=${JOBS:-4}
fetch() {
  local archive="$1.${5:-tar.gz}"
  if [ ! -f "$archive" ]; then
    if [ -f "$src/$archive" ]; then cp "$src/$archive" .
    else curl -fsSL --retry 3 "$3" -o "$archive"; fi
  fi
  echo "$2  $archive" | sha256sum -c -
  if [ ! -d "$4" ]; then tar xf "$archive"; fi
}
# Keep the supplied archive, headers, objects and static library in lockstep.
# This revision contains Sony ARW 6 and the ILCE-7M5 camera matrix.
libraw_rev=81b02b2d1a20fccdf6cc957fe4a689671be37554
raw_src="LibRaw-$libraw_rev"
if [ -f "$src/libraw.tar.gz" ]; then cp "$src/libraw.tar.gz" "$raw_src.tar.gz"; fi
fetch "$raw_src" 83626bd442484611d6c1e525858e3e3dc8e61b844e65b6498ec11b9a99963636 "https://codeload.github.com/LibRaw/LibRaw/tar.gz/$libraw_rev" "$raw_src"
fetch zlib 9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23 https://zlib.net/fossils/zlib-1.3.1.tar.gz zlib-1.3.1
fetch jpeg 04705c110cb2469caa79fb71fba3d7bf834914706e9641a4589485c1f832565b https://www.ijg.org/files/jpegsrc.v9f.tar.gz jpeg-9f
fetch tiff f698d94f3103da8ca7438d84e0344e453fe0ba3b7486e04c5bf7a9a3fabe9b69 https://download.osgeo.org/libtiff/tiff-4.7.1.tar.gz tiff-4.7.1
fetch upstream-libpng d925722864837ad5ae2a82070d4b2e0603dc72af44bd457c3962298258b8e82d https://distfiles.macports.org/libpng/libpng-1.6.55.tar.xz libpng-1.6.55 tar.xz
fetch upstream-lcms2 d11af569e42a1baa1650d20ad61d12e41af4fead4aa7964a01f93b08b53ab074 https://distfiles.macports.org/lcms2/lcms2-2.17.tar.gz lcms2-2.17
cfg=(--prefix="$prefix" --host=wasm32-unknown-none --disable-shared --enable-static)
if [ ! -f "$prefix/lib/libz.a" ]; then
  (cd zlib-1.3.1 && emconfigure ./configure --prefix="$prefix" --static && emmake make -j$jobs && emmake make install)
fi
if [ ! -f "$prefix/lib/libjpeg.a" ]; then
  (cd jpeg-9f && emconfigure ./configure --prefix="$prefix" --host=i686-unknown-linux-gnu --disable-shared --enable-static && emmake make -j$jobs libjpeg.la && emmake make install-libLTLIBRARIES install-includeHEADERS && cp jconfig.h "$prefix/include/")
fi
if [ ! -f "$prefix/lib/libpng16.a" ]; then
  (cd libpng-1.6.55 && emconfigure ./configure "${cfg[@]}" --disable-tools --disable-tests && emmake make -j$jobs && emmake make install)
fi
if [ ! -f "$prefix/lib/libtiff.a" ]; then
  (cd tiff-4.7.1 && emconfigure ./configure "${cfg[@]}" --disable-tools --disable-tests --disable-contrib --disable-docs --disable-cxx --disable-lzma --disable-libdeflate --disable-webp --disable-lerc --disable-jbig --disable-zstd --disable-opengl && emmake make -C libtiff -j$jobs && emmake make -C libtiff install)
fi
if [ ! -f "$prefix/lib/liblcms2.a" ]; then
  (cd lcms2-2.17 && emconfigure ./configure "${cfg[@]}" --without-tiff --without-jpeg && emmake make -C src -j$jobs && emmake make -C src install && emmake make -C include install)
fi
raw_lib="$prefix/lib/libraw-$libraw_rev.a"
if [ ! -f "$raw_lib" ]; then
  export raw_obj="$work/obj/$libraw_rev"
  mkdir -p "$raw_obj"
  cd "$raw_src"
  python3 -c "import re;print(*re.findall(r'src/[\w/]+\.cpp',open('Makefile.am').read().split('lib_libraw_a_SOURCES =')[1].split('lib_libraw_r_a_CXXFLAGS')[0]),sep='\n')" |
    xargs -P "$jobs" -n1 sh -ec 'obj="$raw_obj/$(basename "$1").o"; [ "$obj" -nt "$1" ] || em++ $CPPFLAGS $CXXFLAGS -w -I. -DLIBRAW_NOTHREADS -DUSE_JPEG -DUSE_JPEG8 -DUSE_ZLIB -c "$1" -o "$obj"' _
  emar rcs "$raw_lib.tmp" "$raw_obj"/*.o
  mv "$raw_lib.tmp" "$raw_lib"
  cd ..
fi
em++ "$src/decoder.cpp" -std=c++17 -I"./$raw_src" -DLIBRAW_NOTHREADS \
  $CXXFLAGS $CPPFLAGS $LDFLAGS "$raw_lib" -ltiff -ljpeg -lpng16 -lz -llcms2 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=4194304 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker,web,node -sFILESYSTEM=0 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU16,HEAPF32,UTF8ToString \
  -sEXPORT_NAME=AirDecoder -o "$base/libraw.mjs"
sha256sum "$base/libraw.wasm"

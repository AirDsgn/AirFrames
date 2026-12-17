"""Assemble the macOS status-bar app. Native builds use only Apple's command-line tools."""
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from stage import APP, VERSION, ROOT, DEFAULT

def minimum(path):
    with open(path, "rb") as f:
        data = f.read(16384)
    magic, _, _, kind, count = struct.unpack_from("<5I", data)
    if magic != 0xfeedfacf or kind != 2:
        raise ValueError(f"Expected Mach-O executable: {path}")
    offset = 32
    for _ in range(count):
        code, size = struct.unpack_from("<II", data, offset)
        if code in (0x32, 0x24):  # LC_BUILD_VERSION / LC_VERSION_MIN_MACOSX
            value, = struct.unpack_from("<I", data, offset+(12 if code==0x32 else 8))
            return value >> 16, (value >> 8) & 255, value & 255
        offset += size
    raise ValueError("Missing macOS deployment target")

def bundle(programs):
    native = sys.platform == "darwin"
    if not native and len(programs)!=2:
        raise RuntimeError("Cross builds require both macOS architectures and rcodesign 0.29")
    out = ROOT/"dist"/"macos"
    out.mkdir(exist_ok=True,parents=True)
    target = out/(APP+".app")
    version = max(minimum(p) for p in programs)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        app = Path(tmp)/target.name
        contents = app/"Contents"
        resources = contents/"Resources"
        program = contents/"MacOS"/APP
        resources.mkdir(parents=True)
        program.parent.mkdir()
        info = {
            "CFBundleDevelopmentRegion":"ru", "CFBundleDisplayName":APP,
            "CFBundleExecutable":APP, "CFBundleIconFile":APP+".icns",
            "CFBundleIdentifier":f"com.{APP.lower()}.desktop",
            "CFBundleInfoDictionaryVersion":"6.0", "CFBundleName":APP,
            "CFBundlePackageType":"APPL", "CFBundleShortVersionString":VERSION,
            "CFBundleVersion":VERSION, "LSMinimumSystemVersion":".".join(map(str,version)),
            "CFBundleSupportedPlatforms":["MacOSX"], "LSApplicationCategoryType":"public.app-category.photography",
            "NSHighResolutionCapable":True, "LSUIElement":True, "NSPrincipalClass":"NSApplication",
            "NSSupportsAutomaticTermination":False, "NSSupportsSuddenTermination":False,
        }
        (contents/"Info.plist").write_bytes(plistlib.dumps(info))
        (contents/"PkgInfo").write_bytes(b"APPL????")
        shutil.copyfile(ROOT/"resources"/(APP+".icns"),resources/(APP+".icns"))
        if native:
            if len(programs)==1:
                shutil.copyfile(programs[0],program)
            else:
                subprocess.run(["lipo","-create",*programs,"-output",program],check=True)
                subprocess.run(["lipo",program,"-verify_arch","arm64","x86_64"],check=True)
        else:
            tool = os.environ.get("RCODESIGN","rcodesign")
            subprocess.run([tool,"macho-universal-create","-o",program,*programs],check=True)
        for path in [app,*app.rglob("*")]:
            path.chmod(0o755 if path.is_dir() or path==program else 0o644)
        if native:
            subprocess.run(["codesign","--force","--sign","-","--timestamp=none",app],check=True)
            subprocess.run(["codesign","--verify","--strict","--deep","--verbose=2",app],check=True)
        else:
            from check_macho import check_bundle
            subprocess.run([tool,"sign","--timestamp-url","none",app],check=True)
            check_bundle(app,compact=True)
        if target.exists():
            if target.is_symlink() or not (target/"Contents"/"MacOS"/APP).is_file():
                raise RuntimeError(f"Unmanaged path: {target}")
            target.rename(Path(tmp)/"previous")
        app.rename(target)
    return target

"""Package native artifacts and verify names, archive integrity and execution bits."""
import gzip
import hashlib
import stat
import tarfile
import zipfile
from pathlib import Path
from stage import APP, ROOT

OUT = ROOT / "dist/release"

def documents(*, windows=False):
    # Archive entry order affects the checksum. A Windows build made on
    # Linux must sort the same way as one produced by a Windows runner.
    def order(path):
        return (path.name.casefold(), path.name) if windows else path.name

    for name in ("LICENSE", "THIRD_PARTY.md","QUICKSTART.md","tools/join_volumes.py",
                 "docs/INTEL_155H.md","docs/screenshots/performance.png",
                 "docs/FIELD_GUIDE.md","docs/METADATA.md","docs/schema/airframes-1.schema.json",
                 "docs/examples/metadata.json","docs/examples/cameras.json","docs/examples/groups.json",
                 "docs/examples/track.gpx"):
        yield name, ROOT/name, False
    for path in sorted((ROOT/"docs/screenshots").glob("dialog-*.png"), key=order):
        yield "docs/screenshots/"+path.name,path,False
    for p in sorted((ROOT/"licenses").iterdir(), key=order):
        if p.is_file():
            yield "licenses/"+p.name,p,False
    # LibRaw CDDL source and wrapper travel with every platform release.
    for p in sorted((ROOT/"wasm/src").iterdir(), key=order):
        if p.name in ("libraw.tar.gz","decoder.cpp","file_stream.hpp","dng_ahd.hpp","dng_stream.hpp","dng_plane.hpp","build.sh"):
            yield "wasm/src/"+p.name,p,False
    yield "src/engine/bayer-kernel.js",ROOT/"src/engine/bayer-kernel.js",False

def verify_name(name, seen, path):
    if (name.startswith("/") or "\\" in name or ".." in name.split("/") or name in seen
            or path.is_symlink() or not path.is_file()):
        raise ValueError(f"Bad archive entry {name}")
    seen.add(name)

def write_archive(name, members, *, tar=False):
    OUT.mkdir(exist_ok=True,parents=True)
    file=OUT/(APP+"-"+name+(".tar.gz" if tar else ".zip"))
    rows=list(members)
    seen=set()
    for entry,path,_ in rows:
        verify_name(entry,seen,path)
    if tar:
        # TarInfo already defaults to the epoch. Keep the gzip header independent
        # of the build clock as well so a local build can match the CI checksum.
        with (gzip.GzipFile(filename=file, mode="wb", compresslevel=6, mtime=0) as stream,
              tarfile.open(fileobj=stream, mode="w") as archive):
            for entry,path,run in rows:
                info=tarfile.TarInfo(entry)
                info.mode=0o755 if run else 0o644
                info.size=path.stat().st_size
                with path.open("rb") as src:
                    archive.addfile(info, src)
        with tarfile.open(file,"r:gz") as archive:
            if set(archive.getnames())!=seen:
                raise RuntimeError("tar member mismatch")
            for entry,path,run in rows:
                member=archive.getmember(entry)
                if (bool(member.mode & 0o111)!=run or
                        archive.extractfile(member).read()!=path.read_bytes()):
                    raise RuntimeError("Damaged archive entry: "+entry)
    else:
        with zipfile.ZipFile(file,"w") as archive:
            for entry,path,run in rows:
                info=zipfile.ZipInfo(entry,(2026,1,1,0,0,0))
                info.create_system=3
                info.external_attr=(stat.S_IFREG | (0o755 if run else 0o644))<<16
                archive.writestr(info,path.read_bytes(),zipfile.ZIP_DEFLATED,compresslevel=6)
        with zipfile.ZipFile(file) as archive:
            if set(archive.namelist())!=seen:
                raise RuntimeError("ZIP member mismatch")
            for entry,path,run in rows:
                if (bool((archive.getinfo(entry).external_attr>>16)&0o111)!=run or
                        archive.read(entry)!=path.read_bytes()):
                    raise RuntimeError("Damaged archive entry: "+entry)
    print(hashlib.sha256(file.read_bytes()).hexdigest(),file.name,flush=True)

def package(target,binaries,application):
    if target=="darwin":
        rows=list(documents())
        for path in sorted(application.rglob("*")):
            if path.is_file():
                rows.append((path.relative_to(application.parent).as_posix(),path,
                             path==application/"Contents"/"MacOS"/APP))
        write_archive("macOS",rows)
        return
    for arch,path in binaries.items():
        name=("Windows" if target=="windows" else "Linux")+("-ARM64" if arch=="arm64" else "")
        rows=[(APP+"/"+path.name,path,True)]
        rows.extend((APP+"/"+entry,p,mode) for entry,p,mode in documents(windows=target=="windows"))
        write_archive(name,rows,tar=target=="linux")


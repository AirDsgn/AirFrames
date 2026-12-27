"""Build the native launcher and all editor assets, optionally producing release archives."""
import argparse
import os
import platform
import subprocess
import sys
from pathlib import Path

from stage import APP, ROOT, DEFAULT, stage, run
from macos import bundle

OS = {"win32":"windows","darwin":"darwin","linux":"linux"}[sys.platform]
ARCH = {"x86_64":"amd64","amd64":"amd64","aarch64":"arm64","arm64":"arm64"}.get(platform.machine().lower())
ARCHES = ("amd64","arm64")

def compile_for(target,arch,desktop,exclusive=False):
    if exclusive and (target,arch,desktop)!=("windows","amd64",True):
        raise ValueError("The Core Ultra 7 launcher requires x64 Windows Desktop")
    prefix="desktop-intel155h-" if exclusive else "desktop-" if desktop else ""
    output = ROOT/"dist"/(prefix+target+"-"+arch)/(APP+(".exe" if target=="windows" else ""))
    output.parent.mkdir(exist_ok=True,parents=True)
    flags = "-s -w -buildid=" + (" -H=windowsgui" if target=="windows" else "")
    tags = ["-tags=appbundle"] if target=="darwin" else []
    if desktop:tags=["-tags=desktop"]
    extra={}
    if exclusive:
        # Meteor Lake supports the x86-64-v3 ISA. Do not require v3 of
        # regular Windows x64 users or change the ARM64 target.
        flags+=" -X main.desktopVariant=intel155h"
        extra["GOAMD64"]="v3"
    run(["go","build","-trimpath","-buildvcs=false","-ldflags="+flags,*tags,"-o",output,"."],
        GOOS=target,GOARCH=arch,**extra)
    output.chmod(0o755)
    print(f"Built {target}/{arch}: {output.name}",flush=True)
    return output

def build(target,arches,check=False,desktop=False):
    stage(windows=target=="windows",check_js=check,desktop=desktop)
    tags=["-tags=desktop"] if desktop else []
    if check:
        run(["go","test",*tags,"-count=1","./..."])
        for arch in arches:
            run(["go","vet",*(["-tags=appbundle"] if target=="darwin" else tags),"./..."],
                GOOS=target,GOARCH=arch)
    binaries={arch:compile_for(target,arch,desktop) for arch in arches}
    if desktop and target=="windows":
        from native_tools import place_ffmpeg
        if "amd64" in binaries and len(arches)>1:
            binaries["intel155h"]=compile_for(target,"amd64",desktop,exclusive=True)
        place_ffmpeg(binaries)
    application=bundle(list(binaries.values())) if target=="darwin" else None
    if target==OS and ARCH in binaries:
        path=application/"Contents"/"MacOS"/APP if application else binaries[ARCH]
        if check:
            subprocess.run([path,"--check"],timeout=60,check=True)
    return binaries,application

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--os",choices=("windows","darwin","linux"),default=OS)
    parser.add_argument("--check",action="store_true",help="Run host, resource and binary checks")
    parser.add_argument("--desktop",action="store_true",help="Windows GUI and native media tools. Linux is QA-only.")
    group=parser.add_mutually_exclusive_group()
    group.add_argument("--release",action="store_true",help="Test and archive both CPU architectures")
    group.add_argument("--run",action="store_true",help="Launch the build for this computer")
    args=parser.parse_args()
    if args.desktop and args.os!="windows" and (args.os!="linux" or args.run or args.release):
        parser.error("Desktop is a Windows application. Use --desktop --os linux --check only for media tests.")
    if args.run and args.os!=OS:
        parser.error("--run requires the native operating system")
    if ARCH is None and not args.release:
        parser.error("Supported architectures: x86-64, arm64")
    arches=ARCHES if args.release else (ARCH,)
    binaries,application=build(args.os,arches,check=args.check or args.release,desktop=args.desktop)
    if args.release and args.desktop:
        from native_tools import package_desktop
        package_desktop(binaries)
    elif args.release:
        from archive import package
        package(args.os,binaries,application)
    elif args.run:
        if OS=="darwin":
            subprocess.run(["open",application],check=True)
        elif OS=="windows":
            subprocess.Popen([str(binaries[ARCH])],close_fds=True)
        else:
            os.execv(binaries[ARCH],[str(binaries[ARCH])])

if __name__=="__main__":
    main()

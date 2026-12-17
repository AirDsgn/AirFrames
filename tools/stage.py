"""Assemble the static site next to a clean copy of its Go host."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

from prepare import ROOT, DEFAULT, generate

APP = "AirFrames"
VERSION = "1.1.3"
LOGO = ROOT / "assets/mark.svg"

def run(args, cwd=DEFAULT, **env):
    variables = dict(os.environ, GOWORK="off", CGO_ENABLED="0", GOFLAGS="-mod=readonly",
                     GOTOOLCHAIN="local", GOAMD64="v1", GOARM64="v8.0")
    variables.update(env)
    subprocess.run([str(s) for s in args], cwd=cwd, env=variables, check=True)

def stage(windows=False, check_js=False, desktop=False):
    DEFAULT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEFAULT.parent) as tmp:
        work = Path(tmp)/"runtime"
        work.mkdir()
        # Copy source files only. A stale build must never become part of the editor.
        for pattern in ("*.go", "go.mod", "go.sum", "*.desktop"):
            for f in (ROOT/"runtime").glob(pattern):
                shutil.copyfile(f,work/f.name)
        for pattern in ("*.go", "bridge.js"):
            for f in (ROOT/"desktop").glob(pattern):
                shutil.copyfile(f,work/f.name)
        shutil.copyfile(LOGO, work/(APP+".svg"))
        for size in (16,24,32,48,64):
            name = f"mark-{size}.png"
            shutil.copyfile(ROOT/"resources"/name, work/name)
        generate(work,check_js=check_js,desktop=desktop)
        if windows:
            # Go's tool directive pins the generator and its dependency checksums.
            resources=work/"winres"
            resources.mkdir()
            for f in (ROOT/"resources").iterdir():
                if f.name=="windows.json" or f.suffix==".png":
                    shutil.copyfile(f,resources/f.name)
            run(["go","tool","go-winres","make","--in","winres/windows.json",
                 "--out","mark","--arch","amd64,arm64"], cwd=work)
            for arch in ("amd64","arm64"):
                if not (work/f"mark_windows_{arch}.syso").is_file():
                    raise RuntimeError(f"No Windows resources generated for {arch}")
        if DEFAULT.exists():
            if DEFAULT.is_symlink() or not (DEFAULT/"go.mod").is_file():
                raise RuntimeError(f"Unmanaged build directory: {DEFAULT}")
            DEFAULT.rename(Path(tmp)/"previous")
        work.rename(DEFAULT)
    return DEFAULT

if __name__=="__main__":
    stage(windows=True,check_js=True)
    run(["go","test","-count=1","./..."])

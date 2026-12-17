"""Re-render launcher artwork from the product SVG using Inkscape 1.x."""
from pathlib import Path
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APP = "AirFrames"
RES = ROOT / "resources"
LOGO = ROOT / "assets/mark.svg"

def chunk(name, data):
    return name.encode("ascii") + struct.pack(">I", 8 + len(data)) + data

def render():
    png = {}
    with tempfile.TemporaryDirectory() as work:
        for size in (16,20,24,32,40,48,64,96,128,256,512,1024):
            path = Path(work) / f"mark-{size}.png"
            subprocess.run(["inkscape", str(LOGO), "--export-area-page", f"--export-width={size}",
                            f"--export-height={size}", f"--export-filename={path}"], check=True)
            data = png[size] = path.read_bytes()
            if struct.unpack(">II", data[16:24]) != (size, size):
                raise ValueError(f"Unexpected image size in {path.name}")
            if size <= 256:
                (RES/path.name).write_bytes(data)
    tags = {"icp4":16, "icp5":32, "icp6":64, "ic07":128, "ic08":256, "ic09":512,
            "ic10":1024, "ic11":32, "ic12":64, "ic13":256, "ic14":512}
    payload = b"".join(chunk(tag, png[size]) for tag,size in tags.items())
    (RES/(APP+".icns")).write_bytes(chunk("icns", payload))

if __name__ == "__main__":
    render()

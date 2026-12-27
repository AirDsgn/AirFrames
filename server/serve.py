"""AirFrames file server. All user data stays in browser storage."""
from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import shutil
import sys
import threading
import webbrowser

ROOT = Path(__file__).resolve().parent.parent

sys.path.insert(0,str(ROOT/"tools"))
from prepare import resources
FILES = {f.resolve() for f in resources(ROOT)}

class Assets(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".mjs": "text/javascript",
                      ".js": "text/javascript", ".glsl": "text/plain",
                      ".xmp": "application/rdf+xml", ".woff2": "font/woff2",
                      ".onnx": "application/octet-stream", ".icc": "application/vnd.iccprofile"}

    def end_headers(self):
        hint = getattr(self, "space_hint", False)
        if hint:
            try:
                root = (os.environ.get("LOCALAPPDATA") if os.name == "nt" else None) or Path.home()
                self.send_header("X-AirFrames-Free-MiB", str(shutil.disk_usage(root).free // (16 << 20) * 16))
            except (OSError, RuntimeError):
                pass
        for key, value in {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store" if hint else "no-cache",
            "Content-Security-Policy": (
                "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                "worker-src 'self' blob:; img-src 'self' blob: data:; "
                "style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; "
                "object-src 'none'; base-uri 'none'; form-action 'none'"),
        }.items():
            self.send_header(key, value)
        super().end_headers()

    def list_directory(self, path):
        return self.send_error(404)

    def send_head(self):
        self.space_hint = False
        path = Path(self.translate_path(self.path)).resolve()
        if self.headers.get("Host", "").lower() not in {
            f"localhost:{self.server.server_port}",f"127.0.0.1:{self.server.server_port}"}:
            return self.send_error(403)
        if path not in FILES and path != ROOT:
            return self.send_error(404)
        self.space_hint = (self.command == "HEAD" and self.path in ("/", "/index.html")
                           and self.headers.get("Sec-Fetch-Site") == "same-origin"
                           and self.headers.get("X-AirFrames-Space") == "1")
        return super().send_head()

    def log_request(self, code="-", size="-"):
        if str(code).startswith(("4", "5")):
            super().log_request(code, size)

if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--host", choices=["127.0.0.1"], default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--no-open", action="store_true")
    opt = parser.parse_args()
    handler=partial(Assets, directory=str(ROOT))
    try:
        listener=ThreadingHTTPServer((opt.host, opt.port),handler)
    except OSError:
        if not opt.port:
            raise
        listener=ThreadingHTTPServer((opt.host,0),handler)
    with listener as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"AirFrames  {url}   [Ctrl+C]", flush=True)
        if opt.open and not opt.no_open:
            threading.Timer(.35, webbrowser.open, (url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

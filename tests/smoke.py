"""Launch the built program with isolated local storage and exercise its embedded page."""
import os
import platform
import re
import subprocess
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
APP="AirFrames"

def binary():
    machine=platform.machine().lower()
    arch={"x86_64":"amd64", "aarch64":"arm64"}.get(machine,machine)
    if sys.platform=="darwin":
        return ROOT/f"dist/macos/{APP}.app/Contents/MacOS"/APP
    return ROOT/"dist"/(platform.system().lower()+"-"+arch)/(APP+(".exe" if os.name=="nt" else ""))

def main():
    process=subprocess.Popen([binary(),"--serve","0"],stdout=subprocess.PIPE,text=True)
    try:
        origin=process.stdout.readline().strip()
        if not re.fullmatch(r"http://localhost:\d+/",origin):
            raise RuntimeError(f"No valid loopback address: {origin!r}")
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,executable_path=os.getenv("CHROMIUM"),
                args=["--enable-unsafe-swiftshader","--disable-background-networking"])
            try:
                page=browser.new_page(locale="ru-RU")
                errors=[]
                page.on("pageerror",lambda e: errors.append(str(e)))
                page.on("response",lambda r: errors.append(r.url) if r.status>=400 else None)
                response=page.goto(origin)
                assert response and response.ok and APP in page.title()
                page.locator('#app[data-ready="true"]').wait_for(state="attached",timeout=45000)
                assert page.evaluate("window.isSecureContext && !!window.indexedDB")
                assert page.evaluate("crossOriginIsolated && typeof SharedArrayBuffer==='function'")
                wasm=page.request.get(origin+"wasm/libraw.wasm",headers={"Range":"bytes=0-3"})
                assert wasm.status==206 and wasm.body()==b"\x00asm"
                assert page.request.get(origin+"tests/lab.html").status==404
                assert not errors,errors
                print(APP,"ready",page.title())
            finally:
                browser.close()
    finally:
        process.terminate()
        process.wait(timeout=12)
        process.stdout.close()

if __name__=="__main__":
    main()

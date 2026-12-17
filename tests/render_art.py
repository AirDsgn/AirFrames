"""Rasterize only the two static interface illustrations in a fresh directory."""
import argparse,re,shutil,os,hashlib
from pathlib import Path
from playwright.sync_api import sync_playwright

assets=Path(__file__).resolve().parents[1]/'assets'
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory',type=Path)
opt=parser.parse_args()
out=opt.directory.resolve()
if out.exists() and (not out.is_dir() or any(out.iterdir())):
    parser.error('Choose an empty output directory.')
out.mkdir(parents=True,exist_ok=True)
with sync_playwright() as client:
    browser=client.chromium.launch(executable_path=os.getenv('CHROME_BIN') or shutil.which('chromium'),
        headless=True,args=['--disable-dev-shm-usage','--disable-gpu-rasterization','--disable-gpu-compositing'])
    try:
        for name in ['first-project','camera']:
            svg=(assets/(name+'.svg')).read_text(encoding='utf-8')
            w,h=map(int,re.search(r'viewBox="0 0 (\d+) (\d+)"',svg).groups())
            page=browser.new_page(viewport={'width':w,'height':h},device_scale_factor=3)
            page.set_content('<!doctype html><style>body{margin:0}svg{display:block}</style>'+svg)
            data=page.screenshot(path=out/(name+'.png'),omit_background=True)
            print(name,3*w,3*h,hashlib.sha256(data).hexdigest())
            page.close()
    finally:
        browser.close()

"""Save JPEGs in the browser edition, then check OS-level photo metadata."""
import argparse
import hashlib
from pathlib import Path
import platform
import subprocess

from PIL import Image
from bridgeqa import editor
from field_workflow import attach, click, ready
from metadata_fixtures import picture


def export_pair(p, out):
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise ValueError("Use a new output directory.")
    path = picture(out/'Input.jpg', 'pentax', '2026:12:19 14:55:38', gps=True, orientation=6)
    original = hashlib.sha256(path.read_bytes()).digest()
    attach(p)
    p.evaluate("()=>af.createProject('JPEG')")
    p.locator('#files').set_input_files(path)
    ready(p, "af.photos.length===1&&!af.imports.size")
    p.evaluate("""()=>af.survey.change({clocks:{
      'pentax-k-3-mark-iii-monochrome':{seconds:-37}
    }},'Часы')""")
    scans = []
    for name in ['default', 'geotagged', 'public']:
        target = out/(name+'.jpg')
        click(p, 'full-export')
        p.click('#metaOptions summary')
        assert p.is_checked('#keepExif') and p.is_checked('#keepCamera')
        if name == 'default':
            assert p.input_value('#keepTime') == 'original' and not p.is_checked('#keepGps')
        elif name == 'geotagged':
            p.select_option('#keepTime', 'corrected')
            p.check('#keepGps')
        else:
            assert p.input_value('#keepTime') == 'corrected' and p.is_checked('#keepGps')
            p.check('#forPublic')
            assert not p.is_checked('#keepGps')
        with p.expect_download(timeout=60000) as download:
            click(p, 'single', '#dialog')
        download.value.save_as(target)
        ready(p, '!af.exporter.busy')
        data = target.read_bytes()
        assert b'DO-NOT-COPY' not in data
        # The fixture has no embedded JPEGs. The marker must occur once.
        assert data.count(b'\xff\xda') == 1
        scans.append(data[data.index(b'\xff\xda'):])
        with Image.open(target) as image:
            image.load()
            m = image.getexif()
            ex = m.get_ifd(34665)
            assert image.size == (320, 480) and m[274] == 1
            assert m[272] == 'PENTAX K-3 Mark III Monochrome'
            assert ex[34855] == 320 and float(ex[37386]) == 77
            assert ex[36867] == '2026:12:19 14:55:' + ('38' if name == 'default' else '01')
            assert ex[37521] == '008' and ex[36881] == '+03:00'
            assert (34853 in m) == (name == 'geotagged')
    assert scans[0] == scans[1] == scans[2]
    assert hashlib.sha256(path.read_bytes()).digest() == original
    assert not p.evaluate('af.errorLog')
    print('PASS browser: default time, corrected time, GPS, redaction, identical JPEG scans and intact input', flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output', type=Path)
    out = cli.parse_args().output.resolve()
    with editor() as page:
        export_pair(page, out)
    script = Path(__file__).resolve()
    if platform.system() == 'Windows':
        subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-STA','-File',
                        script.with_suffix('.ps1'),'-Directory',out],check=True,timeout=45)
    if platform.system() == 'Darwin':
        subprocess.run(['xcrun','swift',script.with_suffix('.swift'),out],check=True,timeout=120)

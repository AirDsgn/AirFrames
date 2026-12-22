"""Electronic levels and unambiguous lens IDs in synthetic camera JPEGs."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import argparse, json, struct, subprocess
from PIL import Image
from bridgeqa import editor, portable
from field_workflow import attach, ready, reload, click
from metadata_export import download, tags
from metadata_fixtures import picture
from metadata_schema import validate


def extension(ricoh, code, byte_order, *, invalid=False, unavailable=False):
    lead = b'RICOH\0' if ricoh else b'PENTAX \0'
    order = '<' if byte_order == b'II' else '>'
    level = bytearray(19 if ricoh else 25)
    if ricoh:
        level[0:3] = bytes([1, 3, 249]) if not unavailable else bytes(3)
    else:
        struct.pack_into(order + 'hh', level, 3, -1, 3)
    header = lead + byte_order + struct.pack(order + 'H', 3)
    start = len(header) + 3 * 12 + 4
    part = lambda tag, kind, n: struct.pack(order + 'HHI', tag, kind, n)
    version = part(0, 1, 4) + bytes([15, 0, 0, 0])
    lens = part(0x3f, 1, 4) + bytes([*code, 0, 0])
    offset = 0xffffffee if invalid else start
    sensor = part(0x22b, 7, len(level)) + struct.pack(order + 'I', offset)
    return header + version + lens + sensor + bytes(4) + level + b'PRIVATE-DO-NOT-COPY'


def fixture(path, ricoh, code, *, standard=False, focal=None, byte_order=b'II', **kwargs):
    picture(path, camera='ricoh' if ricoh else 'pentax')
    with Image.open(path) as original:
        exif = original.getexif()
        values = exif.get_ifd(34665)
        exif[271] = 'RICOH IMAGING COMPANY, LTD.'
        if not standard:
            for tag in [42035, 42036, 37893]:
                values.pop(tag, None)
        if focal:
            values[37386] = focal
        values[37500] = extension(ricoh, code, byte_order, **kwargs)
        exif[34665] = values
        content = exif.tobytes()
        pixels = original.copy()
    pixels.save(path, quality=90, exif=content)
    assert b'PRIVATE-DO-NOT-COPY' in path.read_bytes()
    return path


def check(p, out):
    with TemporaryDirectory() as folder:
        src = Path(folder)
        inputs = [fixture(src/'smc.jpg', False, [4, 24]),
                  fixture(src/'hd.jpg', False, [9, 24], byte_order=b'MM'),
                  fixture(src/'compact.jpg', True, [31, 8]),
                  fixture(src/'disabled.jpg', True, [31, 8], unavailable=True),
                  fixture(src/'conflict.jpg', False, [9, 24], standard=True),
                  fixture(src/'incomplete.jpg', False, [1, 0], invalid=True),
                  fixture(src/'different.jpg', False, [4, 24], focal=75)]
        attach(p)
        p.evaluate("()=>af.createProject('Электронный уровень')")
        p.locator('#files').set_input_files(inputs)
        ready(p, f'af.photos.length==={len(inputs)}&&!af.imports.size||af.errorLog.length')
        assert not p.evaluate('af.errorLog')
        reload(p)
        p.evaluate("af.select([shot('hd.').id],shot('hd.').id)")
        click(p, 'i-meta')
        info = p.locator('#dialog').inner_text()
        assert 'HD PENTAX-FA 77mm F1.8 Limited · код объектива' in info and info.count('уровень камеры')==2, info
        p.locator('.shot-info').get_by_text('Крен', exact=True).scroll_into_view_if_needed()
        p.locator('#dialog').screenshot(path=out/'level.png', animations='disabled')
        p.keyboard.press('Escape')
        assert not p.evaluate("af.photos.some(x=>JSON.stringify(x.meta).includes('DO-NOT-COPY'))")
        target = download(p, out/'level.zip', """()=>af.exporter.start(af.photos,{format:'jpeg',
            mode:'full',quality:.92,metadata:{camera:true,time:'original',gps:false,json:true}})""")
        validate(target)
        with ZipFile(target) as z:
            rows = json.loads(z.read('metadata.json'))['photos']
            assert len(rows)==len(inputs)
            for row in rows:
                name = row['originalFileName']
                data = z.read(row['relativePath'])
                assert b'PRIVATE-DO-NOT-COPY' not in data and b'DO-NOT-COPY-' not in data
                dest = out/name
                dest.write_bytes(data)
                output = tags(dest)
                assert output['ExifTool:Validate']=='0 0 0'
                assert not any(k.startswith(('Pentax:', 'GPS:')) or 'SerialNumber' in k for k in output)
                assert row['azimuthDeg'] is None and row['latitude'] is None
                assert row['pitchDeg']==output.get('ExifIFD:CameraElevationAngle')
                assert row['lensModel']==output.get('ExifIFD:LensModel')
                if name in ('hd.jpg','smc.jpg','compact.jpg'):
                    raw = tags(src/name, False)
                    assert row['sources']['pitch']==row['sources']['roll']=='electronic-level'
                    assert row['pitchDeg']==raw['Pentax:PitchAngle']==(3.5 if name=='compact.jpg' else -1.5)
                    assert row['rollDeg']==raw['Pentax:RollAngle']==(-1.5 if name=='compact.jpg' else .5)
                    assert row['sources']['lens']=='lens-id'
                    label = subprocess.check_output(['exiftool','-s3','-Pentax:LensType',src/name],text=True).strip()
                    assert row['lensModel']==label,(name,label,row['lensModel'])
                if name=='disabled.jpg':
                    assert row['rollDeg'] is None and row['pitchDeg'] is None
                if name=='conflict.jpg':
                    assert row['lensModel'].startswith('smc ') and row['pitchDeg']==-2.5
                    assert row['sources']['lens']==row['sources']['pitch']=='exif'
                if name=='incomplete.jpg':
                    assert all(row[k] is None for k in ('pitchDeg','rollDeg','lensModel'))
                    assert row['iso']==320 and row['focalLengthMm']==77
                if name=='different.jpg':
                    assert row['lensModel'] is None and row['focalLengthMm']==75
        private = download(p, out/'no-camera.zip', """()=>af.exporter.start(af.photos,{format:'jpeg',
            mode:'full',quality:.92,metadata:{camera:false,gps:false,json:true}})""")
        validate(private)
        with ZipFile(private) as z:
            for row in json.loads(z.read('metadata.json'))['photos']:
                assert all(row[k] is None for k in ('pitchDeg','rollDeg','lensModel','lensMake'))
                assert not {'pitch','roll','lens','lensMake'}.intersection(row['sources'])
                with Image.open(z.open(row['relativePath'])) as image:
                    assert not {42035,42036,37893,37500}.intersection(image.getexif().get_ifd(34665))
        assert not p.evaluate('af.errorLog')
        print('PASS real EXIF reader on lens codes, two level layouts, missing data and privacy')


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output',type=Path)
    edition=cli.add_mutually_exclusive_group()
    edition.add_argument('--native',action='store_true')
    edition.add_argument('--html',type=Path)
    opt=cli.parse_args()
    opt.output.mkdir(parents=True,exist_ok=True)
    with portable(opt.html) if opt.html else editor(opt.native) as page:
        check(page,opt.output)

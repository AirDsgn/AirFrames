"""Check project-specific GPS permission using real single-file UI downloads."""
from pathlib import Path
from zipfile import ZipFile
import argparse
import json
from bridgeqa import editor, portable
from field_workflow import attach, click, ready, reload
from metadata_export import tags
from metadata_fixtures import fixtures


def exercise(p, folder):
    attach(p)
    photo = fixtures(folder/'fixtures')/'W-001.jpg'

    def new(name):
        p.evaluate('async name=>{if(af.project)await af.goHome();await af.createProject(name)}', name)
        p.locator('#files').set_input_files(photo)
        ready(p, 'af.photos.length===1&&!af.photos[0].pending&&!af.imports.size')
        assert p.evaluate('af.photos[0].meta.gps.latitude') == 50.25
        return p.evaluate('af.project.id')

    def options(gps, public, quick=False):
        click(p, 'web-export' if quick else 'full-export')
        p.click('#metaOptions summary')
        assert p.is_checked('#keepExif') and p.is_checked('#keepCamera')
        assert p.input_value('#keepTime') == 'original'
        assert p.is_checked('#keepGps') == gps and p.is_checked('#forPublic') == public

    def save(filename):
        target = folder/filename
        with p.expect_download(timeout=60000) as dl:
            click(p, 'single', '#dialog')
        dl.value.save_as(target)
        ready(p, '!af.exporter.busy')
        return target

    def check_jpeg(path, gps):
        m = tags(path)
        assert m['IFD0:Model'] == 'RICOH GR IV Monochrome'
        assert m['ExifIFD:DateTimeOriginal'] == '2026:12:19 14:55:01'
        assert m['ExifIFD:SubSecTimeOriginal'] == '008'
        assert m['ExifIFD:OffsetTimeOriginal'] == '+03:00'
        assert m['ExifIFD:ISO'] == 320 and m['ExifIFD:FocalLength'] == 18.3
        assert not any('SerialNumber' in key or 'MakerNote' in key for key in m)
        if gps:
            assert m['Composite:GPSLatitude'] == 50.25
        else:
            assert not any('GPS' in key for key in m)

    pid = new('Съёмка 1')
    options(False, False)
    assert p.input_value('#outFormat') == 'jpeg'
    check_jpeg(save('default.jpg'), False)
    options(False, False)
    p.check('#keepGps')
    check_jpeg(save('geotagged.jpg'), True)
    reload(p)
    options(True, False)
    p.keyboard.press('Escape')
    options(False, True, quick=True)
    p.keyboard.press('Escape')
    new('Съёмка 2')
    options(False, False)
    check_jpeg(save('second.jpg'), False)
    p.evaluate('async id=>{await af.goHome();await af.openProject(af.projects.find(p=>p.id===id))}',pid)
    ready(p,'af.photos.length===1&&!af.imports.size')
    options(True, False)
    p.check('#withJson')
    p.check('#forPublic')
    assert not p.is_checked('#keepGps')
    with ZipFile(save('public.zip')) as z:
        assert sorted(z.namelist()) == ['W-001.jpg', 'metadata.json']
        record = json.loads(z.read('metadata.json'))
        row = record['photos'][0]
        assert not record['geolocationIncluded'] and not record['trackIncluded']
        assert row['cameraModel']=='RICOH GR IV Monochrome'
        assert row['captureTimeOriginal']=='2026-12-19T14:55:01.008+03:00'
        for key in ('latitude', 'longitude', 'altitudeM', 'gpsTime', 'gpsSource', 'azimuthDeg',
                    'track', 'courseDeg', 'speedMps', 'gpsAccuracyM', 'gpsProcessingMethod'):
            assert row[key] is None, (key,row[key])
        public = folder/'public.jpg'
        public.write_bytes(z.read('W-001.jpg'))
        check_jpeg(public, False)
    reload(p)
    options(False, True)
    assert p.is_checked('#withJson')
    assert p.evaluate('af.photos[0].meta.gps.latitude')==50.25
    assert not p.evaluate('af.errorLog')
    print('PASS EXIF on by default, GPS opt-in scoped to project and export mode, public JPEG + JSON, two reloads')


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--native', action='store_true')
    parser.add_argument('--html', type=Path)
    args=parser.parse_args()
    with portable(args.html) if args.html else editor(args.native) as page:
        exercise(page,args.output)

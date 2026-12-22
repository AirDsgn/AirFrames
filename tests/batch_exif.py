"""Compare every JPEG in a geotagged package to the equivalent public export."""
from datetime import datetime, timedelta
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import json, subprocess, argparse
from linked_scale import exercise
from metadata_export import download, jpeg_scan
from metadata_schema import validate
from bridgeqa import editor, portable


def inspect(target, count, public):
    validate(target)
    scans = {}
    with TemporaryDirectory() as root, ZipFile(target) as z:
        prefix = '' if public else 'Complete/'
        entries = json.loads(z.read(prefix + 'metadata.json'))['photos']
        assert len(entries) == count
        assert ('Complete/track.gpx' in z.namelist()) == (not public)
        for i, entry in enumerate(entries):
            assert entry['originalFileName'] == f'{i // 2 + 1:06}.dng'
            jpeg = z.read(prefix + entry['relativePath'])
            scans[entry['id']] = sha256(jpeg_scan(jpeg)).digest()
            (Path(root) / f'{i}.jpg').write_bytes(jpeg)
        command = ['exiftool', '-j', '-n', '-G1', '-validate', '-warning', '-all', '-ext', 'jpg', root]
        photos = json.loads(subprocess.check_output(command))
        assert len(photos) == count
        for tags in photos:
            i = int(Path(tags['SourceFile']).stem)
            entry = entries[i]
            assert tags.get('ExifTool:Validate') == '0 0 0', (i, tags.get('ExifTool:Warning'))
            assert tags['IFD0:Model'] == entry['cameraModel']
            assert tags['IFD0:Orientation'] == 1
            assert tags['ExifIFD:FocalLength'] == entry['focalLengthMm'] == (77 if i % 2 else 18.3)
            assert tags['ExifIFD:ISO'] == entry['iso'] == 320
            assert tags['ExifIFD:ExposureTime'] == entry['exposureSeconds'] == .008
            assert tags['ExifIFD:SubSecTimeOriginal'] == '008'
            assert tags['ExifIFD:OffsetTimeOriginal'] == '+03:00'
            instant = datetime(2026, 12, 19, 14, 55, 1) + timedelta(seconds=i)
            original = instant + timedelta(seconds=(i % 2) * 37)
            selected = original if public else instant
            assert tags['ExifIFD:DateTimeOriginal'] == selected.strftime('%Y:%m:%d %H:%M:%S')
            assert entry['captureTimeExported'] == selected.isoformat() + '.008+03:00'
            assert entry['captureTimeOriginal'] == original.isoformat() + '.008+03:00'
            assert entry['captureTimeCorrected'] == instant.isoformat() + '.008+03:00'
            if public:
                assert not any(k.startswith('GPS:') for k in tags)
                assert entry['track'] is None and entry['latitude'] is None
            else:
                lat = 10 + (i + 1.008) * 1e-6
                assert abs(tags['Composite:GPSLatitude'] - lat) < 1e-9
                assert abs(entry['latitude'] - lat) < 1e-9
                assert tags['Composite:GPSLongitude'] == entry['longitude'] == 20
                assert 'GPS:GPSImgDirection' not in tags
                assert entry['gpsEstimated'] and entry['gpsSource'] == 'gpx-interpolated'
        print('PASS', count, 'JPEGs and JSON rows verified independently in', target.name, flush=True)
    return scans


def batch(page, out, count):
    exercise(page, out, count)
    all_ids = page.evaluate("af.survey.ordered().map(p=>p.id)")
    assert len(set(all_ids)) == count
    complete = download(page, out / 'Complete.zip', """()=>af.exporter.start(af.survey.ordered(),{
        format:'jpeg',mode:'full',reconstruction:true,title:'Complete',neutral:true,original:true,
        separate:true,quality:.96,destination:'zip',track:true,
        metadata:{gps:true,camera:true,time:'corrected',json:true}})""")
    scans = inspect(complete, count, False)
    assert list(scans) == all_ids
    public = download(page, out / 'Public.zip', """()=>af.exporter.start(af.survey.ordered(),{
        format:'jpeg',mode:'full',quality:.96,metadata:{gps:true,public:true,time:'original',json:true}})""")
    public_scans = inspect(public, count, True)
    assert list(public_scans) == all_ids and public_scans == scans
    print('PASS unchanged JPEG scan data for all', count, 'pairs', flush=True)
    assert not page.evaluate("af.errorLog")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--count', type=int, default=64)
    edition = parser.add_mutually_exclusive_group()
    edition.add_argument('--native', action='store_true')
    edition.add_argument('--html', type=Path)
    args = parser.parse_args()
    if not 4 <= args.count <= 50000 or args.count % 2:
        parser.error('Use an even count between 4 and 50000')
    args.output.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix='af-batch-') as profile:
        with portable(args.html) if args.html else editor(args.native, profile=profile) as page:
            batch(page, args.output, args.count)

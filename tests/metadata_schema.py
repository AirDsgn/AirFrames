"""Validate a real AirFrames ZIP or directory against the versioned schema.
Run on complete, trusted local exports. The example in docs contains just the sidecars.
"""
from pathlib import Path, PurePosixPath
import argparse
import contextlib
import copy
import json
import xml.etree.ElementTree as ET
import zipfile

from jsonschema import Draft202012Validator
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT/'docs/schema/airframes-1.schema.json').read_text(encoding='utf8'))
Draft202012Validator.check_schema(SCHEMA)
validator = Draft202012Validator(SCHEMA)
geo = ('latitude longitude altitudeM gpsSource gpsAccuracyM gpsEstimated gpsTime gpsDatum '
       'gpsProcessingMethod dop hdop vdop pdop speedMps courseDeg courseReference track '
       'azimuthDeg azimuthReference').split()


@contextlib.contextmanager
def contents(path):
    if path.is_dir():
        root = path.resolve()
        def read(name):
            item = (root/name).resolve()
            if not item.is_relative_to(root):
                raise ValueError('Unsafe file path')
            return item.open('rb')
        yield {x.relative_to(root).as_posix() for x in root.rglob('*') if x.is_file()},read
    else:
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if not n.endswith('/')]
            assert len(names) == len(set(names)) and z.testzip() is None
            yield set(names),z.open


def validate(path,example=False):
    with contents(path) as (names,read):
        meta, = [n for n in names if PurePosixPath(n).name == 'metadata.json']
        prefix = meta[:-len('metadata.json')]
        names = {n[len(prefix):] for n in names if n.startswith(prefix)}
        assert ('groups.json' in names) == ('cameras.json' in names)
        def document(filename):
            with read(prefix+filename) as f:
                data = json.load(f)
            validator.validate(data)
            assert filename.removesuffix('.json') in data or filename == 'metadata.json' and 'photos' in data
            return data

        data = document('metadata.json')
        shots = {p['id']:p for p in data['photos']}
        assert len(shots) == len(data['photos']) == data['photoCount'] > 0
        assert data['trackIncluded'] == ('track.gpx' in names)
        if 'track.gpx' in names:
            assert data['geolocationIncluded']
            with read(prefix+'track.gpx') as f:
                root = ET.parse(f).getroot()
            tracks = {t.findtext('{*}name') for t in root.findall('{*}trk')}
            assert tracks and None not in tracks
            for shot in shots.values():
                if shot['track']:
                    assert shot['track']['id'] in tracks
        if 'cameras.json' in names:
            cameras, groups = document('cameras.json'),document('groups.json')
            for key in ['projectId','schemaVersion']:
                assert cameras[key] == groups[key] == data[key]
            ids = {c['id'] for c in cameras['cameras']}
            assert len(ids) == len(cameras['cameras'])
            assert ids == {p['cameraId'] for p in shots.values() if p['cameraId'] is not None}
            members = {}
            for group in groups['groups']:
                ref = group['referencePhotoId']
                assert ref in shots and ref not in members and group['members']
                members[ref] = (group['id'],None,'reference')
                for item in group['members']:
                    key = item['photoId']
                    assert key in shots and key not in members
                    members[key] = (group['id'],ref,item['status'])
            for key,p in shots.items():
                if key in members:
                    assert (p['groupId'],p['referencePhotoId'],p['associationStatus']) == members[key]
                else:
                    assert p['groupId'] is None and p['referencePhotoId'] is None
                    assert p['associationStatus'] in (None,'excluded')
        paths = set()
        for p in shots.values():
            file = p['relativePath']
            rel = PurePosixPath(file)
            assert not rel.is_absolute() and '..' not in rel.parts and '\\' not in file
            assert rel.name == p['exportedFileName'] and rel.as_posix() == file
            assert file.casefold() not in paths
            paths.add(file.casefold())
            if not data['geolocationIncluded']:
                assert all(p[k] is None for k in geo)
                assert not any(k in p['sources'] for k in ('gps','gpsVia','azimuth'))
            if data['timeMode']=='none':
                assert all(p[k] is None for k in ('captureTimeOriginal','captureTimeCorrected',
                    'captureTimeExported','captureInstantUtc','utcOffsetOverride','clockOffsetSeconds','gpsTime'))
            if (p['gpsSource'] or '').startswith('gpx-'):
                assert p['gpsEstimated']
            if example:
                continue
            assert (file in names) == data['imagesWritten']
            if data['imagesWritten']:
                with read(prefix+file) as stream, Image.open(stream) as image:
                    assert image.size == (p['exportedWidth'],p['exportedHeight'])
                    assert image.getexif().get(274,1)==p['geometry']['orientationOutput']==1
            else:
                assert p['captureTimeExported'] is None
        # Fail closed on malformed records. Preserve forward-compatible fields.
        broken = copy.deepcopy(data)
        broken['photos'][0]['latitude'] = 100.1
        assert not validator.is_valid(broken)
        broken['photos'][0]['latitude'] = data['photos'][0]['latitude']
        broken['photos'][0]['futureExtension'] = {'test': True}
        validator.validate(broken)
        print('OK',path.name,'photos',len(shots),'schema',data['schemaVersion'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('exports',type=Path,nargs='*')
    args = parser.parse_args()
    validate(ROOT/'docs/examples',example=True)
    for path in args.exports:
        validate(path)

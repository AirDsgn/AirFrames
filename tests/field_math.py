"""Independent numerical checks for two-camera timing and exported ray matrices.

Run from the project root with Python, NumPy and Node. No files or browser profile
are created. Python datetime and NumPy provide references for the production JS.
"""
from datetime import datetime, timedelta, timezone
from itertools import product
import json
import math
from random import Random
import subprocess

import numpy as np


def editor(script, data):
    payload = json.dumps(data, separators=(',', ':'))
    prefix = "import {readFileSync} from 'node:fs';const tests=JSON.parse(readFileSync(0,'utf8'));\n"
    output = subprocess.check_output(
        ['node', '--input-type=module', '-e', prefix + script], input=payload.encode()
    )
    return json.loads(output)


def clocks():
    # Cross leap days and year changes with two cameras whose UTC offsets,
    # fractional correction and sub-millisecond burst times differ.
    rng = Random(607)
    records, expected = [], []
    base = datetime(1999, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
    dates = [base, base.replace(year=2026), base.replace(year=2024, month=2, day=29),
             base.replace(year=2000, month=2, day=28)]
    for i in range(6000):
        zone = rng.choice([-720, -420, -210, 0, 180, 330, 345, 525, 570, 765, 840])
        delta = rng.choice([-86400111, -37000, -4, -1, 0, 5, 69, 80001, 86399999])
        instant = rng.choice(dates) + timedelta(milliseconds=rng.randrange(-500, 500))
        local = instant.astimezone(timezone(timedelta(minutes=zone)))
        sub = rng.randrange(1000000)
        camera = local - timedelta(milliseconds=delta)
        raw_fraction = f'{camera.microsecond // 1000:03}{sub:06}'
        fraction = f'{instant.microsecond // 1000:03}{sub:06}'
        records.append([camera.strftime('%Y:%m:%d %H:%M:%S'), raw_fraction, local.strftime('%z'), delta])
        label = local.strftime('%Y-%m-%dT%H:%M:%S') + '.' + fraction + local.isoformat()[-6:]
        expected.append([round(instant.timestamp() * 1000), sub, i, label])

    result = editor("""
        import {readClock,capture,sortPhotos,stamp} from './src/metadata/time.js';
        const p={survey:{clocks:{},sort:'time'}};
        const rows=tests.map(([wall,sub,zone,d],i)=>{
          const model=i%2?'Ricoh':'Pentax';
          p.survey.clocks[model.toLowerCase()+'/'+i]={seconds:d/1000};
          return {meta:{model,clock:readClock(wall,sub,zone)},sessionId:String(i),order:i};
        });
        console.log(JSON.stringify(sortPhotos(rows,p).map(row=>{
          const {corrected,utcMs}=capture(row,p);
          return [utcMs,Number(corrected.fraction.slice(3)),row.order,stamp(corrected)];
        })))""", records)
    expected.sort()
    for actual, ref in zip(result, expected, strict=True):
        assert actual == ref, (actual, ref)
    print('PASS', len(expected), 'UTC instants, leap days and sub-millisecond ordering')


def ray(matrix, x, y, active, focal):
    mm = active @ ((matrix @ [x, y, 1])[:2] - .5)
    return np.r_[mm, focal]


def angle(r, s):
    return math.degrees(math.atan2(np.linalg.norm(np.cross(r, s)), np.dot(r, s)))


def optics():
    rng = Random(3460)
    data = []
    cases = product([18.3, 77], range(1, 9), range(4), [False, True], [False, True], [-45, -12.5, 0, 32.25, 45])
    for focal, exif, rot, fx, fy, straight in cases:
        dx, dy = [rng.uniform(.09, .98) for _ in range(2)]
        x, y = rng.random() * (1 - dx), rng.random() * (1 - dy)
        zoom = rng.choice([1, 1.2, 2, 5])
        data.append([focal, exif, rot, fx, fy, straight, [x, y, dx, dy], zoom])

    result = editor("""
        import {geometryFor} from './src/metadata/optics.js';
        import {sizeOf} from './src/engine/geometry.js';
        const result=tests.map(([focal,sourceOrientation,turn,flipX,flipY,angle,[x,y,w,h],digitalZoom])=>{
          const t=sourceOrientation>4,m={width:t?4128:6192,height:t?6192:4128,
            model:focal>40?'PENTAX K-3 Mark III Monochrome':'RICOH GR IV Monochrome',focal,digitalZoom,sourceOrientation};
          const c={turn,flipX,flipY,angle,x,y,w,h,aspect:'free'};
          return [sizeOf(m,c),geometryFor(m,c)];
        });
        console.log(JSON.stringify(result))""", data)
    max_angle = max_point = 0
    for case, (out, cal) in zip(data, result, strict=True):
        focal, exif, rot, fx, fy, straight, rect, zoom = case
        geo = cal['geometry']
        assert geo['originalWidth'] == 6192 and geo['originalHeight'] == 4128
        mat = np.array(geo['outputToSensorUV']).reshape((3, 3), order='F')
        for xy in product([0, 1], repeat=2):
            uv = (mat @ [*xy, 1])[:2]
            assert (uv >= -1e-7).all() and (uv <= 1 + 1e-7).all(), case
        # Recover the optical axis using the documented matrix convention.
        screen = (np.linalg.inv(mat) @ [.5, .5, 1])[:2] * [out['w'], out['h']]
        error = max(abs(screen - geo['principalPointPx']))
        max_point = max(max_point, error)
        assert error < 1e-6, (case, error)
        active = np.diag([23.3 / zoom, 15.5 / zoom])
        axes = [('horizontalFovDeg', (0, .5), (1, .5)), ('verticalFovDeg', (.5, 0), (.5, 1))]
        for key, a, b in axes:
            result_angle = angle(ray(mat, *a, active, focal), ray(mat, *b, active, focal))
            error = abs(result_angle - cal[key])
            max_angle = max(max_angle, error)
            assert error < 1e-6, (case, key, error)
    print('PASS', len(result), 'matrices, max. projection error', max_point, 'px, FOV', max_angle, 'degrees')


if __name__ == '__main__':
    clocks()
    optics()

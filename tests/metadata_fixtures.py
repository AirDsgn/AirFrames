"""Generated images and tracks only. No camera originals or private locations in this suite."""
from pathlib import Path
from PIL import Image, ImageDraw, TiffImagePlugin
from datetime import datetime, timedelta

R = TiffImagePlugin.IFDRational

def picture(path, camera='ricoh', clock='2026:12:19 14:55:01', sub='008', zone='+03:00',
            gps=False, orientation=1, size=(480,320), zoom=1, method=True):
    ricoh=camera=='ricoh'
    image=Image.new('RGB',size,'#b7b0aa' if ricoh else '#ece1cb')
    draw=ImageDraw.Draw(image)
    for x in range(0,size[0],36):
        for y in range(0,size[1],48):
            draw.rectangle((x+4,y+6,x+27,y+41),fill='#714c3c',outline='#eeebe5',width=2)
            draw.line((x+15,y+6,x+15,y+40),fill='#ccc2b2',width=2)
    draw.polygon([(0,0),(180,0),(0,125)],fill='#53665d')
    draw.line([(0,35),(250,40),(301,260)],fill='#e4ba3b',width=5)
    draw.ellipse((72,84,124,136),fill='#1c394a')
    if not camera:
        image.save(path,quality=91)
        return path
    e=Image.Exif()
    e[271]='RICOH IMAGING COMPANY, LTD.' if ricoh else 'PENTAX'
    e[272]='RICOH GR IV Monochrome' if ricoh else 'PENTAX K-3 Mark III Monochrome'
    e[274]=orientation
    ex={33434:R(1,125),33437:R(28,10),34855:320,37380:R(-1,3),37386:R(183,10) if ricoh else R(77),
        40962:size[0],40963:size[1],41988:R(zoom),41989:28 if ricoh else 118,
        42035:'RICOH' if ricoh else 'PENTAX',42036:'GR IV LENS 18.3mm F2.8' if ricoh else 'smc PENTAX-FA 77mm F1.8 Limited',
        42033:'DO-NOT-COPY-BODY',42037:'DO-NOT-COPY-LENS',37500:b'private note',
        37893:R(-5,2),37510:b'ASCII\0\0\0DO-NOT-COPY-COMMENT'}
    if clock:
        ex[36867]=clock
        if sub: ex[37521]=sub
        if zone: ex[36881]=zone
    e[34665]=ex
    if gps:
        e[34853]={0:bytes([2,3,0,0]),1:'N',2:(R(50),R(15),R(0)),3:'W',4:(R(7),R(30),R(0)),5:b'\x01',6:R(45,10),
                  7:(R(11),R(55),R(1008,1000)),12:'K',13:R(72,10),14:'T',15:R(72),16:'T',17:R(190),29:'2026:12:19',31:R(23,10)}
        if method:e[34853][27]=b'ASCII\0\0\0GPS'
    image.save(path,exif=e.tobytes()) if str(path).endswith('.tif') else image.save(path,quality=94,exif=e)
    return path

def fixtures(directory):
    root=Path(directory)
    root.mkdir(exist_ok=True,parents=True)
    picture(root/'W-001.jpg',gps=True)
    picture(root/'Unspecified.jpg',gps=True,method=False)
    picture(root/'A-002.jpg','pentax','2026:12:19 14:55:38',sub='008',orientation=6)
    picture(root/'A-003.jpg','pentax','2026:12:19 14:55:49',sub='190')
    picture(root/'W-004.jpg',clock='2026:12:19 14:55:31',sub='010')
    picture(root/'Empty.jpg',camera=None)
    picture(root/'Local.jpg',clock='2026:12:19 14:55:16',zone=None)
    picture(root/'Zoom.png',orientation=8,zoom=2)
    picture(root/'Photo.webp',gps=True)
    picture(root/'Photo.tif',gps=True)
    for v in ('1.0','1.1'):
        def pt(t,lat,lon=None):
            iso=(datetime(2026,12,19,11,55)+timedelta(seconds=t)).isoformat()+'Z'
            return (f'<trkpt lat="{lat}" lon="{lon if lon is not None else -7.5}"><ele>{12+t/10}</ele>'
                    f'<time>{iso}</time><hdop>0.8</hdop><extensions><test:speed>1.1</test:speed>'
                    '<test:course>270</test:course><test:accuracy>3.2</test:accuracy></extensions></trkpt>')
        track=(f'<gpx version="{v}" xmlns="http://www.topografix.com/GPX/{v.replace(".","/")}" creator="Test" xmlns:test="urn:test">'
               f'<trk><trkseg>{pt(0,50.25)}{pt(10,50.2501)}{pt(20,50.2502)}{pt(70,50.2503)}</trkseg>'
               f'<trkseg>{pt(75,50.2504)}{pt(81,50.2505)}</trkseg></trk></gpx>')
        (root/f'walk-{v}.gpx').write_text(track,encoding='utf-8')
    return root

if __name__=='__main__':
    import sys
    fixtures(sys.argv[1])

"""Metadata reader coverage. Header fixtures exercise container dispatch, not proprietary pixel codecs."""
from pathlib import Path
import argparse
import struct
from PIL import Image
from bridgeqa import editor
from metadata_fixtures import fixtures


def canon(tiff):
    # A Canon CMT1 carries IFD0. CMT2 and CMT4 carry independent TIFF
    # roots for EXIF and GPS. Keep the old offsets into the fixture's data.
    def box(kind,content):
        return struct.pack('>I4s',8+len(content),kind) + content
    endian = '>' if tiff[:2] == b'MM' else '<'
    pos = struct.unpack_from(endian+'I',tiff,4)[0]
    size = struct.unpack_from(endian+'H',tiff,pos)[0]
    ifd0 = bytearray(tiff)
    sub = {}
    for i in range(size):
        offset = pos+2+i*12
        tag = struct.unpack_from(endian+'H',tiff,offset)[0]
        if tag in (34665,34853):
            ifd0[offset:offset+2] = b'\xff\xef'
            item = bytearray(tiff)
            item[4:8] = tiff[offset+8:offset+12]
            sub[tag] = bytes(item)
    return (box(b'ftyp',b'crx \0\0\0\0') + box(b'mdat',bytes(270000)) +
        box(b'moov',box(b'uuid',bytes(16)+box(b'CMT1',ifd0)+box(b'CMT2',sub[34665])+box(b'CMT4',sub[34853]))))


def panasonic(jpeg,model=b'RICOH GR IV Monochrome\0',truncate=False):
    # The only image in the container is a tagged preview. Read exposure
    # metadata from it, keeping IFD0's conflicting ISO and orientation.
    entries=[(0x17,3,1,640),(0x2e,7,len(jpeg),256),(272,2,len(model),128),(274,3,1,8)]
    file=bytearray(b'IIU\0'+struct.pack('<I',24)+bytes(16)+struct.pack('<H',len(entries)))
    for values in entries:
        file.extend(struct.pack('<HHII',*values))
    file=file.ljust(128,b'\0')+model
    return file.ljust(256,b'\0')+(jpeg[:-20] if truncate else jpeg)


def samples(root):
    tif = (root/'Photo.tif').read_bytes()
    jpeg = (root/'W-001.jpg').read_bytes()
    with Image.open(root/'W-001.jpg') as im:
        payload = im.info['exif'][6:]
    assert tif[:2] == b'II' and payload[:2] == b'MM'
    files = {'ORF.ORF':b'IIRO'+tif[4:], 'ORS.ORF':b'IIRS'+tif[4:],
             'Big.ORF':b'MMOR'+payload[4:], 'Lumix.RW2':b'IIU\0'+tif[4:],
             'Split.RW2':panasonic(jpeg),'Short.RW2':panasonic(jpeg,truncate=True),
             'Mismatch.RW2':panasonic(jpeg,b'Another camera\0'),
             'Test.PEF':payload, 'IFDs.CR3':canon(payload),
             'X.RAF':b'FUJIFILMCCD-'+bytes(72)+struct.pack('>II',96,len(jpeg))+bytes(4)+jpeg,
             'Bad.CR3':struct.pack('>I',1)+b'ftypcrx '+bytes(4),
             'Small.ARW':b'II*\0\xfc\xff\xff\xff'}
    for name,content in files.items():
        (root/name).write_bytes(content)
    return [root/n for n in ['W-001.jpg','Photo.webp','Photo.tif','Zoom.png','Empty.jpg',*files]]


def check(p,root):
    files = samples(root)
    p.locator('body').evaluate("""body=>{
        const input=document.createElement('input');input.id='probe';input.multiple=true;
        input.type='file';input.hidden=true;body.append(input);
    }""")
    p.locator('#probe').set_input_files(files)
    results=p.locator('#probe').evaluate("""async input=>{
        const {readMetadata}=await import('/src/metadata/read.js');
        const result={};for(const f of input.files)result[f.name]=await readMetadata(f);return result;
    }""")
    for name,r in results.items():
        assert 'DO-NOT-COPY' not in str(r) and 'private note' not in str(r)
        if name in ('Split.RW2','Short.RW2','Mismatch.RW2'):
            assert r['iso']==640 and r['sources']['iso']=='rw2' and r['sourceOrientation']==8
            assert not any(k in r for k in ('exifWidth','width','height','planeSize'))
            if name=='Split.RW2':
                assert r['focal']==18.3 and r['equivalent']==28 and r['sources']['equivalent']=='embedded-exif'
                assert r['clock']['fraction']=='008' and r['gps']['via']=='embedded-exif'
            else:
                assert not any(k in r for k in ('focal','equivalent','gps','clock'))
            continue
        if name in ('Bad.CR3','Small.ARW','Empty.jpg'):
            assert not any(r.get(k) for k in ('model','date','gps')), (name,r)
            continue
        assert (r.get('model')=='RICOH GR IV Monochrome' and r.get('focal')==18.3 and
                r.get('iso')==320 and r.get('date')=='2026-12-19T14:55:01.008+03:00'),(name,r)
        if name=='Zoom.png':
            assert r['digitalZoom']==2 and r['orientation']==8
        else:
            assert r.get('gps',{}).get('latitude')==50.25 and r['gps']['longitude']==-7.5, (name,r)
    print('PASS camera metadata headers, both TIFF byte orders, unmapped private tags and invalid inputs')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    with editor() as page:
        check(page,fixtures(args.output))

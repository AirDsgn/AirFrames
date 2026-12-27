"""Inspect both Windows binaries with pefile (not required to build or run)."""
from pathlib import Path
import json,sys,hashlib,struct
import pefile
from xml.etree import ElementTree as ET

def inspect(out,desktop=False):
    result={}
    targets=[('amd64',0x8664,'windows-amd64'),('arm64',0xaa64,'windows-arm64')]
    if desktop:targets.append(('intel155h',0x8664,'intel155h-windows-amd64'))
    for arch,machine,folder in targets:
        path=out/(('desktop-' if desktop else '')+folder)/'AirFrames.exe'
        obj=pefile.PE(str(path),fast_load=True)
        obj.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY[k] for k in ('IMAGE_DIRECTORY_ENTRY_RESOURCE','IMAGE_DIRECTORY_ENTRY_IMPORT')])
        assert obj.FILE_HEADER.Machine==machine
        # IMAGE_SUBSYSTEM_WINDOWS_GUI, PE32+ and NX_COMPAT.
        assert obj.OPTIONAL_HEADER.Subsystem==2 and obj.OPTIONAL_HEADER.Magic==0x20b
        assert obj.OPTIONAL_HEADER.DllCharacteristics&0x100
        assert obj.OPTIONAL_HEADER.DllCharacteristics&0x40
        assert {lib.dll.lower() for lib in obj.DIRECTORY_ENTRY_IMPORT}=={b'kernel32.dll'}
        items={}
        for entry in obj.DIRECTORY_ENTRY_RESOURCE.entries:
            for file in entry.directory.entries:
                data=file.directory.entries[0].data.struct
                items[entry.id,file.id]=obj.get_data(data.OffsetToData,data.Size)
        asm=ET.fromstring(items[24,1])
        requested=asm.find('.//{*}requestedExecutionLevel').attrib
        assert requested=={'level':'asInvoker','uiAccess':'false'}
        assert 'permonitorv2' in asm.find('.//{*}dpiAwareness').text.lower()
        assert '1.4.0'.encode('utf-16le') in items[16,1]
        group=items[14,1]
        assert struct.unpack_from('<HHH',group)==(0,1,10)
        sizes=[]
        for i in range(10):
            w,h,_,_,planes,bits,total,rid=struct.unpack_from('<4BHHIH',group,6+14*i)
            w=w or 256
            h=h or 256
            data=items[3,rid]
            assert len(data)==total and planes==1 and bits==32
            assert w==h and w not in sizes
            if data[:8]==b'\x89PNG\r\n\x1a\n':
                assert struct.unpack_from('>2I',data,16)==(w,w)
            else:
                assert struct.unpack_from('<II',data,4)==(w,2*w)
            sizes.append(w)
        assert sorted(sizes)==[16,20,24,32,40,48,64,96,128,256]
        result[arch]=dict(bytes=path.stat().st_size,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
            machine=hex(machine),subsystem='Windows GUI',startup=requested['level'],iconSizes=sorted(sizes),ASLR=True,NX=True)
        obj.close()
    if desktop:assert result['amd64']['sha256']!=result['intel155h']['sha256']
    return result

if __name__=='__main__':
    root=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/'dist'
    print(json.dumps(inspect(root,"--desktop" in sys.argv),indent=2))


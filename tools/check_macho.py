"""Check the bundle seals and the SHA-256 of every executable page in a Universal 2 app.
Only the local, explicitly ad-hoc release is handled here. Never edit a developer-signed file.
"""
from pathlib import Path
from struct import pack, unpack_from
import hashlib, plistlib, sys

def expect(ok,message):
    if not ok:
        raise ValueError(message)

def digest(data):
    return hashlib.sha256(data).digest()

def resources(contents):
    blob=(contents/'_CodeSignature/CodeResources').read_bytes()
    catalog=plistlib.loads(blob)
    files=catalog['files2']
    expect(set(files)=={f.relative_to(contents).as_posix() for f in (contents/'Resources').rglob('*') if f.is_file()},
        'Resource list incomplete')
    for name,entry in files.items():
        path=contents/name
        expect(not path.is_symlink() and digest(path.read_bytes())==entry['hash2'],'Resource seal: '+name)
    return blob

def macho_slices(b):
    expect(unpack_from('>2I',b)==(0xcafebabe,2),'Expected a two-slice fat Mach-O')
    end=48
    for i,cpu in enumerate((0x01000007,0x0100000c)):
        arch,sub,start,length,align=unpack_from('>5I',b,8+i*20)
        expect(arch==cpu and align>=14 and start%(1<<align)==0 and start>=end,'Universal architecture/alignment')
        end=start+length
        expect(end<=len(b),'Truncated slice')
        magic,cpu2,sub2,kind,ncmds,sz=unpack_from('<6I',b,start)
        expect((magic,cpu2,sub2,kind)==(0xfeedfacf,cpu,sub,2),'Bad slice')
        pos=start+32
        sig=None
        for _ in range(ncmds):
            cmd,n=unpack_from('<2I',b,pos)
            expect(n>=8 and pos+n<=start+32+sz,'Mach-O command size')
            if cmd==0x1d:
                expect(sig is None,'Multiple signatures')
                sig,allocated=unpack_from('<2I',b,pos+8)
                expect(sig+allocated==length and sig>=32+sz,'Signature range')
            pos+=n
        expect(sig is not None and pos==start+32+sz,'Signature or load commands missing')
        yield ('x86_64','arm64')[i],start,sig,allocated

def check_bundle(root,compact=False):
    contents=Path(root)/'Contents'
    res=resources(contents)
    info=(contents/'Info.plist').read_bytes()
    ident=plistlib.loads(info)['CFBundleIdentifier'].encode()+b'\0'
    exe=contents/'MacOS/AirFrames'
    b=bytearray(exe.read_bytes())
    changed=False
    for arch,start,code_length,alloc in macho_slices(b):
        top=start+code_length
        magic,nbytes,number=unpack_from('>3I',b,top)
        expect(magic==0xfade0cc0 and 28<=nbytes<=alloc,'Superblob header')
        entries={}
        for i in range(number):
            tag,ofs=unpack_from('>2I',b,top+12+i*8)
            magic,lenblob=unpack_from('>2I',b,top+ofs)
            expect(tag not in entries and 12+number*8<=ofs and 8<=lenblob<=nbytes-ofs,'Invalid embedded blob')
            entries[tag]=b[top+ofs:top+ofs+lenblob]
        expect(set(entries)=={0,2} or (compact and set(entries)=={0,2,65536}
            and entries[65536]==pack('>II',0xfade0b01,8)),'Unexpected certificate or slot')
        cd=entries[0]
        magic,n,version,flags,hashat,idat,special,pages,limit,hs,kind,platform,shift=unpack_from('>9I4B',cd)
        expect(magic==0xfade0c02 and flags&2 and limit==code_length and hs==32 and kind==2,'Ad-hoc SHA-256 required')
        expect(cd[idat:idat+len(ident)]==ident and special==3,'Unexpected bundle identifier or special slots')
        expect(version>=0x20400 and unpack_from('>Q',cd,80)[0]&1,'Not a main executable')
        step=1<<shift
        expect(pages==(limit+step-1)//step and hashat+hs*pages<=n and hashat>=hs*3,'Page table dimensions')
        def verify(i,block):
            a=hashat+i*hs
            expect(cd[a:a+hs]==digest(block),f'{arch}: bad hash in slot {i}')
        for i,block in enumerate([info,entries[2],res],1):verify(-i,block)
        for i in range(pages):verify(i,b[start+i*step:start+min((i+1)*step,limit)])
        # rcodesign 0.29 emits an empty, optional CMS envelope for ad-hoc
        # signatures. Use the canonical absent-CMS form (as Go's linker does)
        # so verification never attempts to parse an empty DER certificate.
        # All code, CodeDirectory and requirement bytes remain untouched.
        if compact and 65536 in entries:
            offset=28
            raw=pack('>III',0xfade0cc0,offset+len(cd)+len(entries[2]),2)
            raw+=pack('>4I',0,offset,2,offset+len(cd))+cd+entries[2]
            b[top:top+alloc]=raw.ljust(alloc,b'\0')
            changed=True
        print(arch,pages,'verified pages, cdhash',digest(cd)[:20].hex())
    if changed:
        exe.write_bytes(b)
        check_bundle(root)
    else:
        print('Sealed resources',len(plistlib.loads(res)['files2']))
if __name__=='__main__':
    check_bundle(sys.argv[1])

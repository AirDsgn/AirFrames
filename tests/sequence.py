"""UI export with portrait, square and landscape frames. Check order, fit and timing."""
from bridgeqa import ROOT,editor
from io import BytesIO
from PIL import Image
from rename import until
import json,subprocess,argparse

def run(native):
    results=ROOT/'build/sequence'/('desktop' if native else 'web')
    results.mkdir(exist_ok=True,parents=True)
    with editor(native) as p:
        p.set_default_timeout(12000)
        p.evaluate("""async()=>{window.af=(await import('/src/main.js')).app;await af.createProject('Полет: 01')}""")
        files=[]
        for i,size in enumerate([(480,270),(220,330),(340,340),(350,140),(271,482),(480,270)]):
            b=BytesIO()
            Image.new('RGB',size,['#d41a1a','#08cb12','#2146ca'][i%3]).save(b,'JPEG')
            files.append(dict(name=f'{i}.jpg',mimeType='image/jpeg',buffer=b.getvalue()))
        p.locator('#files').set_input_files(files)
        until(p,'af.photos.length===6&&!af.imports.size')
        p.keyboard.press('Control+a')
        until(p,'af.selected.length===6')
        p.locator('[data-action="full-export"]:visible').first.click()
        p.select_option('#dialog #outFormat','mp4')
        p.select_option('#dialog #outSpeed','5')
        p.screenshot(path=results/'dialog.png')
        with p.expect_download(timeout=60000) as item:p.click('#dialog [data-action=zip]')
        path=results/'six.mp4'
        assert item.value.suggested_filename=='Полет_ 01.mp4'
        item.value.save_as(path)
        v=p.evaluate('af.exporter.last.video')
        print('video',v,flush=True)
        assert not native or v['encoder'] in ['libx264','h264_nvenc','h264_amf','h264_qsv']
        assert not p.evaluate('af.errorLog')
        stream=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','stream=codec_name,width,height,nb_frames,duration','-of','json',path]))['streams'][0]
        print(stream)
        assert [stream['codec_name'],stream['width'],stream['height'],int(stream['nb_frames']),float(stream['duration'])]==['h264',1920,1080,6,1.2]
        frames=subprocess.check_output(['ffmpeg','-v','error','-i',path,'-vf','scale=192:108','-f','rawvideo','-pix_fmt','rgb24','-'])
        for i in range(6):
            n=192*108*3
            frame=Image.frombytes('RGB',(192,108),frames[i*n:(i+1)*n])
            c=frame.getpixel((95,53))
            assert c.index(max(c))==i%3,(i,c)
            assert (max(frame.getpixel((9,54)))<20)==(i in (1,2,4)),i
            assert (max(frame.getpixel((96,4)))<20)==(i==3),i
        print('Frame order, letterboxing and timestamps OK')

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--desktop',action='store_true')
    run(args.parse_args().desktop)

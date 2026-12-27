"""Same 150 Full HD pictures for WebCodecs and native FFmpeg. Requires Chromium, FFmpeg and ffprobe."""
from bridgeqa import editor,ROOT
import pathlib,subprocess,json,sys
OUT=ROOT/'build/benchmark'

def main():
    OUT.mkdir(parents=True,exist_ok=True)
    clip=pathlib.Path(sys.argv[1]) if len(sys.argv)>1 else OUT/'full.mp4'
    if not clip.exists():
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=30','-t','5',
            '-c:v','libx264','-threads','4','-preset','veryfast','-crf','18','-g','60','-pix_fmt','yuv420p','-y',clip],check=True)
    subprocess.run(['ffmpeg','-v','error','-i',clip,'-frames:v','150','-q:v','3','-y',OUT/'in%03d.jpg'],check=True)
    frames=sorted(OUT.glob('in???.jpg'))
    assert len(frames)==150
    results={}
    for native in [False,True]:
        with editor(native) as p:
            name='Desktop' if native else 'Web'
            p.evaluate("""()=>{const el=document.createElement('input');el.type='file';el.id='bench';el.multiple=true;el.hidden=true;document.body.append(el)}""")
            p.locator('#bench').set_input_files(frames)
            data=p.evaluate("""async()=>{
              const list=[...document.querySelector('#bench').files].sort((a,b)=>a.name.localeCompare(b.name));
              const {createRenderer}=await import('/src/engine/render.js');
              const {decode}=await import('/src/engine/decode.js');
              const {renderExport}=await import('/src/engine/export.js');
              const {defaults}=await import('/src/core/settings.js');
              const engine=await createRenderer({lazy:true});
              const f=await decode(list[0],list[0].name);
              const src=await engine.gpu.upload(f);
              const s={...defaults(src.meta),Exposure2012:.4,Contrast2012:18,ConvertToGrayscale:true,GrayMixerRed:25};
              const develop=async()=>{
                const {target}=await engine.develop(src,s,{w:1920,h:1080});
                await engine.gpu.fence();
                engine.gpu.release(target);
              };
              await develop(); // compile once
              const t=performance.now();
              await develop();
              const effect=performance.now()-t;
              const test=await renderExport(engine,src,s,{mode:'full',format:'png'});
              const file=await createImageBitmap(test.blob);
              const cv=new OffscreenCanvas(file.width,file.height),ctx=cv.getContext('2d');
              ctx.drawImage(file,0,0);file.close();
              const data=ctx.getImageData(0,0,1920,1080).data;
              const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
              if(!data.some((x,i)=>i%4===0&&x>60))throw Error('empty export');
              const renderer=engine.gpu.renderer;
              engine.gpu.destroy(src);engine.dispose();
              return {renderer,effect_ms:effect,sha256:digest,path:test.renderPath||'tiles'};
            }""")
            print(name,data,flush=True)
            out=OUT/(name+'.mp4')
            with p.expect_download(timeout=90000) as action:
                result=p.evaluate("""async()=>{
                  const {encodeSequence}=await import('/src/engine/sequence.js');
                  const {download}=await import('/src/ui/export.js');
                  const list=[...document.querySelector('#bench').files].sort((a,b)=>a.name.localeCompare(b.name));
                  const start=performance.now();
                  const {blob,encoder}=await encodeSequence(list,30,new AbortController().signal);
                  const ms=performance.now()-start;
                  download('sequence.mp4',blob);
                  return {ms,encoder,fps:150000/ms};
                }""")
            action.value.save_as(out)
            stats=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','stream=codec_name,width,height,nb_frames,duration','-of','json',out]))
            v=stats['streams'][0]
            assert [v['width'],v['height'],int(v['nb_frames']),float(v['duration'])]==[1920,1080,150,5],v
            assert not native or result['encoder'] in ['libx264','h264_nvenc','h264_qsv','h264_amf']
            results[name]={**data,**result,'video':v}
            print(name,result,flush=True)
    (OUT/'short.json').write_text(json.dumps(results,indent=2,ensure_ascii=False),encoding='utf-8')
    assert results['Desktop']['path']=='gpu-surface'
if __name__=='__main__':main()

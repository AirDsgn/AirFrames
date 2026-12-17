"""An independent double precision box integral with rotations and EXIF inversions."""
from session import browser,write_measurement
with browser('tests/lab.html') as (page,errors):
    result=page.evaluate("""async()=>{
      const {createRenderer}=await import('/src/engine/render.js');
      const {defaultCrop}=await import('/src/core/settings.js');
      const {fullRect}=await import('/src/engine/geometry.js');
      const renderer=await createRenderer(),gpu=renderer.gpu;
      const rows=[];
      const lin=b=>b<=.04045?b/12.92:((b+.055)/1.055)**2.4;
      function exif(tag,x,y,W,H){
        switch(tag){
          case 1:return [x,y];case 2:return [W-1-x,y];
          case 3:return [W-1-x,H-1-y];case 4:return [x,H-1-y];
          case 5:return [y,x];case 6:return [y,H-1-x];
          case 7:return [W-1-y,H-1-x];case 8:return [W-1-y,x];
        }
      }
      for(const [W,H,format,encoding,gain] of [
         [199,131,'byte',0,1],[227,129,'uint',1,2.07],[131,227,'float',2,1],
         [8256,51,'uint',1,2]]){
        const ctor=format==='byte'?Uint8Array:format==='uint'?Uint16Array:Float32Array;
        const high=format==='byte'?255:format==='uint'?65535:1;
        const samples=ctor.from({length:4*W*H},(_,i)=>{
            const u=(((i+1)*231661+i*i*37)%561997)/561997;
            return i%4===3?high:format==='float'?u*2.7-.15:u*high;
        });
        const reference=Float64Array.from(samples,n=>format==='byte'?lin(n/255):n*gain/high);
        const source=W>8192?await gpu.layered({pixels:samples,w:W,h:H}):gpu.texture(W,H,format,samples);
        for(let tag=1;tag<=8;tag++)for(const turn of W>8192?[0]:[0,1,2,3]){
          const width=tag<5?W:H,height=tag<5?H:W;
          const A=turn%2?height:width,B=turn%2?width:height;
          const flipX=(turn+tag)%2===0,flipY=tag%3===1;
          const meta={width,height,orientation:tag};
          Object.assign(source,{meta,orientation:tag,encoding,gain});
          const e=W>8192?0:3,fw=A-2*e,fh=B-2*e;
          const crop={...defaultCrop(),x:e/A,y:e/B,w:fw/A,h:fh/B,turn,flipX,flipY};
          const w=Math.floor(fw**.69),h=Math.floor(fh**.71);
          const tex=renderer.ingest(source,crop,fullRect(),w,h);
          const actual=gpu.read(tex);
          let max=0,mean=0,count=0;
          for(let j=0;j<h;j++)for(let i=0;i<w;i++){
            const x0=i*fw/w,x1=(i+1)*fw/w,y0=j*fh/h,y1=(j+1)*fh/h;
            const sum=[0,0,0];
            for(let y=Math.floor(y0);y<y1;y++)for(let x=Math.floor(x0);x<x1;x++){
              const w0=(Math.min(x1,x+1)-Math.max(x0,x))*(Math.min(y1,y+1)-Math.max(y0,y));
              let a=flipX?A-1-x-e:x+e,b=flipY?B-1-y-e:y+e;
              if(turn===1)[a,b]=[b,height-1-a];
              else if(turn===2)[a,b]=[width-1-a,height-1-b];
              else if(turn===3)[a,b]=[width-1-b,a];
              const [sx,sy]=exif(tag,a,b,W,H);
              const index=(sx+sy*W)*4;
              for(let k=0;k<3;k++)sum[k]+=w0*reference[index+k];
            }
            for(let k=0;k<3;k++){
              const v=sum[k]/((x1-x0)*(y1-y0)),d=Math.abs(actual[(i+j*w)*4+k]-v);
              if(!Number.isFinite(d))throw new Error('nonfinite at '+i+','+j);
              max=Math.max(max,d);mean+=d;count++;
            }
          }
          gpu.release(tex);
          rows.push({W,H,w,h,format,tag,turn,flipX,flipY,max,mae:mean/count,count,layers:source.layerSize||null});
        }
        gpu.destroy(source);
      }
      gpu.trim();return {rows,gpu:gpu.stats()};
    }""")
    result['errors']=errors
    write_measurement('coverage',result)
    worst=max(result['rows'],key=lambda r:r['max'])
    print(len(result['rows']),'cases, channels',sum(v['count'] for v in result['rows']),'worst',worst)
    assert len(result['rows'])==104 and not errors
    assert result['gpu']['active']==16384 and worst['max']<.000004
    print('PASS coverage')

"""Off-centre, unequal, paired and equal targets on panoramic linear RGB plates."""
import os
from session import browser,write_measurement
with browser('tests/lab.html') as (page,errors):
    rows=page.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        const {defaultCrop}=await import('/src/core/settings.js');
        const {webGeometry}=await import('/src/engine/geometry.js');
        const renderer=await createRenderer(),gpu=renderer.gpu;
        const W=768,H=160;
        const plates=[
          ['flat',[]],
          ['central',[[384,32,1]]],
          ['edge',[[88,29,1]]],
          ['two-distinct',[[96,32,1],[672,27,.93]]],
          ['two-equal',[[96,32,1],[672,32,1]]],
          ['joint',[[280,24,1],[488,24,.8]]],
          ['other-side',[[682,32,1],[102,29,.91]]]
        ];
        const rows=[];
        for(const [name,objects] of plates){
          const rgb=new Float32Array(W*H*4);
          for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
            const i=(y*W+x)*4;
            const obj=objects.find(([cx,r])=>(x+.5-cx)**2+(y+.5-H/2)**2<r*r);
            const dye=obj?.[2]??0;
            rgb[i]=.04+.89*dye;rgb[i+1]=.04+.19*dye;rgb[i+2]=.04+.05*dye;rgb[i+3]=1;
          }
          const meta={width:W,height:H,orientation:1};
          const source=Object.assign(gpu.texture(W,H,'float',rgb),{meta,gain:1,encoding:2,orientation:1});
          for(const turn of [0,1,2,3])for(const flip of [false,true])for(const inset of [0,.035]){
            const vertical=!!(turn%2);
            const c={...defaultCrop(),x:inset,y:inset,w:1-2*inset,h:1-2*inset,turn,flipX:flip,flipY:flip};
            const focus=renderer.focus(source,c);
            const {crop,w,h}=webGeometry(meta,c,'exact',focus);
            const start=vertical?crop.y:crop.x,span=vertical?crop.h:crop.w;
            const reversed=(turn>1)!==flip;
            const a=reversed?1-start-span:start,b=a+span;
            const retention=objects.map(([center,r])=>Math.max(0,Math.min(b*W,center+r)-Math.max(a*W,center-r))/(2*r));
            // Count physical signal area in the output after sampling the selected crop through WebGL.
            const frame=renderer.ingest(source,crop,{x:0,y:0,w:1,h:1},vertical?144:256,vertical?256:144);
            const out=gpu.read(frame);
            gpu.release(frame);
            let signal=0;
            for(let i=0;i<out.length;i+=4)if(out[i]>.42)signal++;
            const pixelArea=W*span*H*(1-2*inset)/(256*144);
            const expected=name==='joint'?objects.reduce((s,o)=>s+Math.PI*o[1]**2,0):objects.length?Math.PI*objects[0][1]**2:0;
            const hit=objects.length===0?Math.abs((a+b)*.5-.5)<1e-5:
              name==='joint'?Math.min(...retention)>.999:
              name==='two-equal'?Math.max(...retention)>.999:retention[0]>.999;
            const relativeArea=expected>0?signal*pixelArea/expected:null;
            const pass=hit&&(name!=='central'||Math.abs((a+b)*.5-.5)<.01)&&
              (relativeArea==null?signal===0:Math.abs(1-relativeArea)<.025);
            rows.push({name,objects,plate:[W,H],turn,flip,inset,output:[w,h],window:[a,b],focus,retention,relativeArea,pass});
          }
          gpu.destroy(source);
        }
        gpu.trim();
        return rows;
    }""")
    fail=[i for i in rows if not i['pass']]
    write_measurement(os.getenv('AF_LABEL','saliency'),dict(tests=len(rows),failed=len(fail),samples=rows,errors=errors))
    print('Panoramas, both orientations, quarter turns, flips, original and existing crop',len(rows),'failures',len(fail))
    for name in sorted(set(i['name'] for i in rows)):
        bad=[r for r in fail if r['name']==name]
        if bad:print(name,len(bad),bad[0]['window'],bad[0]['retention'],bad[0]['relativeArea'])
    assert not errors and not fail
    print('PASS off-centre smart crop')

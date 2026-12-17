"""Measure spatial frequency selectivity, rotation response and overshoot in float light."""
from session import browser,write_measurement
import sys,statistics
name=sys.argv[1] if len(sys.argv)>1 else 'presence'
with browser('tests/lab.html') as (p,errors):
    result=p.evaluate("""async()=>{
        const {createRenderer}=await import('/src/engine/render.js');
        const {defaults}=await import('/src/core/settings.js');
        const engine=await createRenderer(),gl=engine.gpu;
        const periods=[2.5,3,4,5,6,7,8,10,12,16,20,24,32,48,64,96,128,192];
        const angles=[0,15,30,45,60,75,90],period=48,w=416,h=(periods.length+3)*period;
        const data=new Float32Array(4*w*h);
        const toAngle=t=>t*Math.PI/180;
        const meta={width:w,height:h,raw:false,kelvin:6500};
        const freq=[],edges=[],fog=[];
        for (const a of angles){
          const c=Math.cos(toAngle(a)),s=Math.sin(toAngle(a));
          const mid=periods.length*period;
          for(let j=0;j<h;j++) for(let i=0;i<w;i++){
            const k=Math.floor(j/period);
            const row=j%period-period/2;
            const x=(i-w/2)*c+row*s;
            const v=k<periods.length?.22+.012*Math.sin(2*Math.PI*x/periods[k]+.36):
              k===periods.length?(x>=0?.70:.06):
              k===periods.length+1?(x>=0?.34:.18):
              .27+.7*(.12+.08*Math.sin(2*Math.PI*(i-w/2)/16));
            data.set([v,v,v,1],4*(j*w+i));
          }
          const source=await gl.upload({w,h,pixels:data,meta});
          const run=async patch=>{
            const {target}=await engine.develop(source,{...defaults(meta),...patch},{w,h});
            try {return gl.read(target);}
            finally{gl.release(target);}
          };
          const texture=await run({Texture:75}),clarity=await run({Clarity2012:75});
          const both=await run({Clarity2012:100,Texture:100});
          const mist=await run({Dehaze:60});
          for(let k=0;k<periods.length;k++){
            let tt=0,cc=0,dd=0;
            for(let j=k*period+16;j<(k+1)*period-16;j++)for(let i=16;i<w-16;i++){
              const at=4*(j*w+i),dx=data[at]-.22;
              tt+=(texture[at]-.22)*dx;
              cc+=(clarity[at]-.22)*dx;
              dd+=dx*dx;
            }
            freq.push({a,px:periods[k],texture:tt/dd,clarity:cc/dd});
          }
          for(const [y,step] of [[mid,.64],[mid+period,.16]]){
            let maxAbs=0,mae=0,n=0;
            for(let j=y+16;j<y+period-16;j++)for(let i=16;i<w-16;i++){
              const at=4*(j*w+i),q=Math.abs(both[at]-data[at]);
              maxAbs=Math.max(maxAbs,q);mae+=q;n++;
            }
            edges.push({a,step,overshoot:maxAbs/step,mae:mae/n});
          }
          let lo=1,hi=0,grey=0;
          for(let j=h-period+16;j<h-16;j++)for(let i=16;i<w-16;i++){
            const at=4*(j*w+i),v=mist[at];
            hi=Math.max(hi,v);lo=Math.min(lo,v);
            grey=Math.max(grey,Math.abs(v-mist[at+1]),Math.abs(v-mist[at+2]));
          }
          fog.push({a,low:lo,high:hi,contrastGain:(hi-lo)/.112,grey});
          gl.destroy(source);
        }
        gl.trim();
        return {freq,edges,fog,stats:gl.stats()};
    }""")
    rows=result['freq']
    response=[]
    for period in sorted(set(r['px'] for r in rows)):
        a=[r for r in rows if r['px']==period]
        t=[r['texture'] for r in a]
        c=[r['clarity'] for r in a]
        response.append(dict(px=period,texture=statistics.mean(t),clarity=statistics.mean(c),spreadT=max(t)-min(t),spreadC=max(c)-min(c)))
    result['mean']=response
    result['errors']=errors
    write_measurement(name,result)
    for p in response: print('px %5.1f T %.4f C %.4f dT %.5f dC %.5f'%tuple(p.values()))
    peak=max(r['overshoot'] for r in result['edges'] if r['step']>.6)
    print('Peak relative overshoot',peak,'moderate',max(r['overshoot'] for r in result['edges'] if r['step']<.6),'contrast',result['fog'][0])
    assert result['stats']['active']==16384 and not errors
    if name=='presence':
        assert peak<.004 and all(r['contrastGain']>1.05 and r['grey']<1e-6 for r in result['fog'])
        assert max(r['spreadC'] for r in response)<.07 and max(r['spreadT'] for r in response)<.13
        assert response[2]['texture']>1.45 and response[2]['clarity']<1.13
        assert response[10]['clarity']>1.46 and response[10]['texture']<1.17
        assert max(response[-1]['texture'],response[-1]['clarity'])<1.05
    print('PASS',name)

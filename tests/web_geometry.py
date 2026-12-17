"""Check output dimensions against exact rational crop fractions before integer resampling."""
import os,random,math
from fractions import Fraction as Q
from session import browser,write_measurement
from mixed_inputs import sizes

def nearest(n):
    return max(1,math.floor(n+Q(1,2)))

cases=[]
def add(k,w,h,cw,ch,turn,fx,fy):
    a,b=(h,w) if turn%2 else (w,h)
    left,top=(1-cw)*fx,(1-ch)*fy
    cases.append((k,w,h,cw,ch,left,top,turn,a*cw,b*ch))

for i in range(50):
    w,h=sizes[i%4]
    f=Q(1) if i%5==0 else Q(100-(i%9+1),100)
    add('batch',w,h,f,f,0,Q(1,2),Q(1,2))
rng=random.Random(6174)
for i in range(4096):
    w=rng.randrange(128,16512);h=rng.randrange(128,16512)
    turn=i%4
    a,b=(h,w) if turn%2 else (w,h)
    cw=Q(rng.randrange(23,1001),1000)
    if i%3==0:ch=cw
    elif i%3==1:ch=Q(rng.randrange(23,1001),1000)
    else:
        ratio=(Q(1),Q(4,5),Q(3,2),Q(16,9),Q(9,16))[i%5]
        cw=min(Q(1),ratio*b/a)*cw
        ch=cw*a/b/ratio
    add('series',w,h,cw,ch,turn,Q(rng.randrange(101),100),Q(rng.randrange(101),100))

with browser('tests/lab.html') as (p,errors):
    rows=p.evaluate("""async cases=>{
      const {webGeometry}=await import('/src/engine/geometry.js');
      return cases.map(([width,height,w,h,x,y,turn],i)=>{
         const meta={width,height},crop={w,h,x,y,turn,angle:0,flipX:false,flipY:false,aspect:'free'};
         const a=webGeometry(meta,crop,'long'),b=webGeometry(meta,crop,'exact',[i%2,.13]),c=webGeometry(meta,crop,'full');
         return [a.w,a.h,b.w,b.h,b.crop.x,b.crop.y,b.crop.w,b.crop.h,c.w,c.h];
      });
    }""",[[w,h,float(cw),float(ch),float(left),float(top),turn] for _,w,h,cw,ch,left,top,turn,*_ in cases])
    failures=[];maxErr=0;maxRatio=0;series=[]
    for i,(case,out) in enumerate(zip(cases,rows,strict=True)):
        k,w,h,cw,ch,left,top,turn,a,b=case
        length=max(a,b)
        wh=[nearest(a*1920/length),nearest(b*1920/length)]
        exact=[1920,1080] if a>=b else [1080,1920]
        full=[nearest(a),nearest(b)]
        u,v,x,y=out[4:8]
        ratio=x*(h if turn%2 else w)/(y*(w if turn%2 else h))
        err=abs(ratio-exact[0]/exact[1])
        maxRatio=max(maxRatio,err)
        maxErr=max(maxErr,max(abs(out[j]-float(side*1920/length)) for j,side in enumerate((a,b))))
        fail=[]
        if wh!=out[:2]:fail.append('long')
        if exact!=out[2:4] or err>1e-8:fail.append('exact')
        if full!=out[8:]:fail.append('full')
        if u<left-1e-10 or v<top-1e-10 or u+x>left+cw+1e-10 or v+y>top+ch+1e-10:fail.append('bounds')
        if k=='batch':series.append(dict(frame=i+1,expected=wh,actual=out[:2]))
        if fail:failures.append(dict(case=i+1,failure=fail,expected=[wh,exact,full],actual=out))
    counts={key:sum(key in f['failure'] for f in failures) for key in ('long','exact','full','bounds')}
    result=dict(cases=len(cases),failures=counts,batch=series,maxLongErrorPx=maxErr,
        maxExactRatioError=maxRatio,firstFailures=failures[:10],errors=errors)
    write_measurement(os.getenv('AF_LABEL','web-geometry'),result)
    print('Total',len(cases),'failed',counts,'max px',maxErr,'max ratio error',maxRatio)
    print('Batch mismatches',[r for r in series if r['expected']!=r['actual']])
    assert not errors and not failures and maxErr<=.500000001
    print('PASS web geometry')


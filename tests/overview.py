"""Compare progressive thumbnail updates with a fresh redraw, including overlapped cards."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from bridgeqa import editor, portable
from field_workflow import fixtures, load


def check(page,root):
    load(page,fixtures(root))
    result=page.evaluate("""async()=>{
      const board=af.board,win=board.window,src=af.photos.slice();
      await af.saves.flush();
      const frame=()=>new Promise(requestAnimationFrame);
      const pixels=()=>new Uint32Array(win.layer.getContext('2d')
        .getImageData(0,0,win.layer.width,win.layer.height).data.buffer);
      const logs=[];
      let redraws=0,patches=0;
      const draw=win.paint,patch=win.repaint;
      win.paint=function(...args){redraws++;return draw.apply(this,args);};
      win.repaint=function(...args){patches++;return patch.apply(this,args);};
      for(const count of [384,2500,50000]){
        const cols=Math.ceil(Math.sqrt(count));
        const affected=[0,1,2,3,4,5,6,7,cols-1,cols,cols+1,(count>>1)-1,count>>1,count-2,count-1];
        for(let i=af.photos.length;i<count;i++){
          const p={...src[i%6],name:'Photo '+i,id:crypto.randomUUID(),order:i};
          af.photos.push(p);af.index.set(p.id,p);board.add(p);
        }
        for(let i=0;i<count;i++){
          const p=af.photos[i];
          p.x=(i%cols-cols/2)*390;p.y=(Math.floor(i/cols)-cols/2)*331;
          p.pending=false;
        }
        const photos=af.photos;
        // A hand-positioned photo on top, a nearby selected outline, negative
        // coordinates and almost coincident edges at sub-pixel overview zoom.
        photos[2].x=photos[1].x+66.5;photos[2].y+=37;
        photos[5].x=photos[4].x+12.4;photos[5].y-=16;
        photos[count-1].x=photos[count-2].x+162;
        af.selection=new Set([photos[2].id,photos[5].id,photos[cols].id,photos[count-1].id]);
        for(const i of affected){
          Object.assign(photos[i],{pending:true,tile:null,draft:{w:3,h:2},meta:null});
        }
        win.invalidate(true);board.fit(false);await frame();await frame();
        if(win.painted!==count||!win.layer||win.layer.hidden)throw Error('Missing atlas '+count);
        for(const [w,h] of [[320,480],[1860,600],[480,480],[480,320],[100,580]]){
          const before=redraws,start=patches;
          for(const i of affected){
            const p=photos[i];
            const tile=new Uint32Array(20*14);
            for(let k=0;k<tile.length;k++)tile[k]=0xff000000|((i+1)*(k+w)*87025);
            Object.assign(p,{pending:false,draft:null,meta:{width:w,height:h},tile});
            board.indexProgress(p);
          }
          await frame();await frame();
          const incremental=pixels();
          if(redraws!==before||patches-start!==affected.length)throw Error('Unexpected repaint count '+[count,redraws-before,patches-start]);
          win.invalidate();await frame();await frame();
          const full=pixels();
          const mismatch=full.findIndex((x,i)=>x!==incremental[i]);
          if(mismatch!==-1)throw Error('Paint mismatch '+[count,w,h,mismatch%win.cache.width,Math.floor(mismatch/win.cache.width),
            incremental[mismatch].toString(16),full[mismatch].toString(16)]);
          logs.push([count,w,h,incremental.length]);
        }
        // A full grid or camera change takes precedence over queued rectangles.
        board.indexProgress(photos[0]);
        const prior=redraws;
        win.invalidate(true);await frame();await frame();
        if(redraws===prior||win.changes.size)throw Error('Old rectangles survived layout change');
      }
      return {tests:logs.length,patches,pixels:logs.reduce((a,v)=>a+v[3],0)};
    }""")
    assert result['tests']==15 and result['patches']==225,result
    print('PASS overview vs fresh redraw, 384 / 2500 / 50000 cards',result)


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    mode=cli.add_mutually_exclusive_group()
    mode.add_argument('--native',action='store_true')
    mode.add_argument('--html',type=Path)
    args=cli.parse_args()
    ctx=portable(args.html) if args.html else editor(args.native)
    with TemporaryDirectory() as tmp,ctx as page:
        check(page,Path(tmp)/'charts')

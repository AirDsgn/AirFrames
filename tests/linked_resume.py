"""Read linked folders after cancel or reload. Only real browser file handles and generated data."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from bridgeqa import editor, portable, picker
from field_workflow import attach, click, ready, reload, fixtures


def prepare(page,root):
    attach(page)
    page.evaluate("()=>af.createProject('Прогулка')")
    picker(page,[fixtures(root)/'A-002.jpg'])
    page.evaluate("""async()=>{
      const fs=await navigator.storage.getDirectory();
      const card=await fs.getDirectoryHandle('Карта памяти с очень длинным названием',{create:true});
      const bytes=await cardFiles.files[0].arrayBuffer();
      for(const name of ['DCIM','Вторая папка']){
        const dir=await card.getDirectoryHandle(name,{create:true});
        for(let i=0;i<48;i++){
          const f=await dir.getFileHandle('IMGP'+String(i+1).padStart(4,'0')+'.JPG',{create:true});
          const out=await f.createWritable();await out.write(bytes);await out.close();
        }
      }
      window.card=card;
    }""")


def interrupted(page,out,hard=False):
    if hard:
        # Reload a tab while the indexers are still active. Only committed rows
        # can be present at the next startup. Do not wait for graceful cleanup.
        page.evaluate("()=>{af.linked.pick(card)}")
        ready(page,"[...af.imports.values()].some(x=>x.done>=3&&x.done<90)")
        page.reload(wait_until='domcontentloaded')
        attach(page)
        ready(page,'!!af.project&&af.photos.length>0')
    else:
        page.evaluate("""async()=>{
          const timer=setInterval(()=>{
            const job=[...af.imports.values()].find(j=>j.done>=5&&j.done<96);
            if(job){
              clearInterval(timer);
              document.querySelector('[data-import="'+job.id+'"]').click();
            }
          },5);
          try{await af.linked.pick(card);}finally{clearInterval(timer)}
        }""")
        reload(page)
    n=page.evaluate("af.photos.length")
    assert 0<n<96,n
    assert page.evaluate("af.survey.folders.length===1&&af.survey.folders[0].pending[0].paths.length===96")
    saved=page.evaluate("""async()=>{
      const p=af.photos[0];
      const name='Общий вид · файл из первой сессии';
      af.applyChanges([{id:p.id,before:{name:p.name,rating:0},after:{name,rating:5}}],'Название и оценка');
      af.survey.change({clocks:{['pentax-k-3-mark-iii-monochrome/'+p.sessionId]:{seconds:-37}}},'Сессия');
      await af.saves.flush();
      return {id:p.id,name,session:p.sessionId,x:p.x,y:p.y,original:p.originalName,ids:af.photos.map(p=>p.id)};
    }""")
    reload(page)
    # A frame shot later belongs to another session even though it is on
    # the same card. Existing rows must keep changes, IDs and positions.
    awaitable="""async hard=>{
      const folder=af.survey.folders[0].handle;
      const a=await folder.getDirectoryHandle('DCIM');
      const orig=await (await a.getFileHandle('IMGP0001.JPG')).getFile();
      const next=await folder.getFileHandle('Позже.JPG',{create:true});
      await orig.stream().pipeTo(await next.createWritable());
      if(hard){
        const known=new Set(af.photos.map(p=>p.sourcePath.join('/')));
        const path=af.survey.folders[0].pending[0].paths.find(k=>!known.has(k));
        const [dir,leaf]=path.split('/');
        await (await folder.getDirectoryHandle(dir)).removeEntry(leaf);
      }
    }"""
    page.evaluate(awaitable,hard)
    click(page,'project-options')
    click(page,'survey-access')
    resume=page.locator('#dialog [data-action="rescan"]')
    resume.wait_for(state='visible')
    assert 'Продолжить' in resume.inner_text()
    if hard:
        page.locator('#dialog').screenshot(path=out/'resume-access.png',animations='disabled')
    else:
        for w,h in [(1280,800),(390,640),(320,490)]:
            page.set_viewport_size({'width':w,'height':h})
            page.locator('#dialog').screenshot(path=out/f'resume-{w}.png',animations='disabled')
            assert page.evaluate("""()=>[...document.querySelectorAll('#dialog .route-list,#dialog .route-list li,#dialog button')]
              .every(el=>el.clientWidth+1>=el.scrollWidth)""")
        page.set_viewport_size({'width':1280,'height':800})
    resume.click()
    ready(page,'af.photos.length==='+str(96 if hard else 97)+'&&!af.imports.size&&!af.survey.folders[0].pending')
    if hard:
        # A missing path may become available after a card is remounted.
        # Recreate only the missing synthetic file in this temporary profile.
        reload(page)
        page.evaluate("""async()=>{
          const {handle,waiting}=af.survey.folders[0];
          if(waiting.length!==1||waiting[0].paths.length!==1)throw Error('Missing path was lost');
          const [dir,leaf]=waiting[0].paths[0].split('/');
          const source=await (await handle.getFileHandle('Позже.JPG')).getFile();
          const f=await (await handle.getDirectoryHandle(dir)).getFileHandle(leaf,{create:true});
          await source.stream().pipeTo(await f.createWritable());
          await af.linked.access();
        }""")
        click(page,'rescan','#dialog')
        ready(page,'af.photos.length===97&&!af.imports.size&&!af.survey.folders[0].pending&&!af.survey.folders[0].waiting')
    reload(page)
    assert page.evaluate("""async s=>{
      const p=af.byId(s.id),other=af.photos.find(x=>x.originalName==='Позже.JPG');
      const session=af.photos.filter(x=>x.sessionId===s.session);
      const catalog=await af.db.list(af.project.id);
      const ok=catalog.length===97&&new Set(catalog.map(r=>r.sourcePath.join('/'))).size===97&&
        p&&p.name===s.name&&p.originalName===s.original&&p.rating===5&&p.x===s.x&&p.y===s.y&&
        session.length===96&&s.ids.every(x=>af.byId(x))&&other.sessionId!==s.session&&
        !af.survey.folders[0].pending&&session.every(x=>af.survey.position(x).seconds===-37)&&
        af.survey.position(other).seconds===0&&af.errorLog.length===0;
      return !!ok;
    }""",saved),page.evaluate("[af.errorLog,af.photos.length,af.photos[0].meta.model,af.survey.position(af.photos[0]).seconds]")
    # A rescan and two competing scans cannot duplicate already known paths.
    page.evaluate("""async()=>{
      const card=af.survey.folders[0].handle;
      await Promise.all([af.linked.pick(card),af.linked.pick(card)]);
      await af.linked.access();
    }""")
    assert page.locator('#dialog [data-action="rescan"]').get_attribute('aria-label')=='Найти новые кадры'
    page.keyboard.press('Escape')
    assert page.evaluate('af.photos.length===97&&af.survey.folders.length===1&&af.linked.open.size===0')
    print('PASS','reload' if hard else 'cancel',n,'of 96 saved, resume, duplicate leaf names, ID, title, rating, position, −37 s, new session, concurrent rescan')


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output',type=Path)
    mode=cli.add_mutually_exclusive_group()
    mode.add_argument('--native',action='store_true')
    mode.add_argument('--html',type=Path)
    args=cli.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    for hard in [False,True]:
        ctx=portable(args.html) if args.html else editor(args.native)
        with TemporaryDirectory() as temp,ctx as page:
            prepare(page,Path(temp)/'inputs')
            interrupted(page,args.output,hard)

"""Exit before deferred thumbnails are generated. Check the actual card, catalog and stale writes."""
from session import *
import sys
folder=Path(sys.argv[1])
with browser() as (p,errors):
    result={'environment':ready(p)}
    import_files(p,[folder/'gradient.jpg',folder/'precision.tif'])
    pid=p.evaluate('af.project.id')
    def check_cover(rev):
        p.wait_for_selector('.project-card .cover img')
        p.wait_for_function("""r=>{const project=af.projects[0];
             return !af.home.covers.has(project.id)&&project.coverDrawn===r;
        }""",arg=rev,timeout=15000)
        row=p.evaluate("""async()=>{
           const hash=async blob=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),v=>v.toString(16).padStart(2,'0')).join('');
           const project=await af.db.get('projects',af.projects[0].id);
           const photo=(await af.db.list(project.id)).sort((a,b)=>a.order-b.order)[0];
           const img=document.querySelector('.project-card .cover img');
           await img.decode();
           return {stored:await hash(project.cover),photo:await hash(photo.thumb),rev:photo.revision,
             shown:await hash(await (await fetch(img.src)).blob()),drawn:photo.thumbRevision,
             state:photo.state.Exposure2012,pinned:project.pinned,modified:project.modified};
        }""")
        assert row['stored']==row['shown']==row['photo'] and row['rev']==row['drawn']==rev,row
        return row
    p.evaluate("async()=>await af.goHome()")
    result['initial']=check_cover(0)
    def edit(ev):
        p.locator('[data-action="open-project"]').first.click()
        p.wait_for_selector('.photo-card')
        p.locator('.photo-card').first.click()
        wait_render(p)
        return p.evaluate("""async n=>{
          const photo=af.active;
          af.adjust({Exposure2012:n},true,'Экспозиция');
          const before={revision:photo.revision,drawn:photo.thumbRevision,dirty:af.dirtyThumbs.has(photo.id),id:photo.id};
          await af.goHome();
          return before;
        }""",ev)
    result['pending']=edit(-1.1)
    assert result['pending']['dirty'] and result['pending']['drawn']<result['pending']['revision']
    result['first']=check_cover(1)
    assert result['first']['state']==-1.1 and result['first']['stored']!=result['initial']['stored']
    p.reload()
    ready(p)
    result['reopened']=check_cover(1)
    assert result['reopened']==result['first']
    # Simulate another user action while the thumbnail is in flight.
    result['secondPending']=edit(.85)
    p.locator('[data-action=project-menu]').first.click()
    action(p,'favorite')
    result['second']=check_cover(2)
    assert result['second']['stored']!=result['first']['stored'] and result['second']['pinned']
    # A late reply for revision 1 cannot replace an already committed 2.
    result['lateWrite']=p.evaluate("""async ([pid,id])=>{
         const other=(await af.db.list(pid)).find(f=>f.id!==id);
         return af.db.commitCover(pid,id,1,other.thumb);
    }""",[pid,result['pending']['id']])
    assert result['lateWrite'] is False
    assert check_cover(2)==result['second']
    p.reload()
    ready(p)
    assert check_cover(2)==result['second']
    # Delete only the just-created test project in this isolated profile.
    result['deleted']=p.evaluate("""async([pid,id])=>{
        const previous=(await af.db.get('projects',pid)).cover;
        await af.db.deleteProject(pid);
        const late=await af.db.commitCover(pid,id,2,previous);
        return {late,count:(await af.db.all('projects')).length,photos:(await af.db.list(pid)).length};
    }""",[pid,result['pending']['id']])
    assert result['deleted']=={'late':False,'count':0,'photos':0}
    clean(p,errors)
    result['errors']=errors
    write_measurement('project-cover',result)
    print('PASS cover',result['first']['stored'][:12],result['second']['stored'][:12],result['deleted'])


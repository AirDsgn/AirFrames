"""Verify early previews and promotion of an unindexed card via the actual pointer path."""
from session import *
import sys

paths=sorted(Path(sys.argv[1]).resolve().glob('*.jpg'))[:12]
assert len(paths)==12
folder=Path('screens')/'progressive'
folder.mkdir(exist_ok=True,parents=True)
with browser() as (p,errors):
    report={'env':ready(p)}
    p.evaluate("""async()=>{
        const {parallelism}=await import('/src/core/pool.js');
        const r=window.progressive={parallelism,drafts:{},ready:[],maxDrafts:0,progress:{}};
        const watch=new MutationObserver(changes=>{
            for(const {target} of changes) {
                const el=target.closest('.indexing'),card=el?.closest('.photo-card');
                if(!card)continue;
                const match=el.title.match(/([0-9]+) из ([0-9]+)/);
                const ratio=parseFloat(target.getAttribute('stroke-dasharray'));
                const file=card.getAttribute('aria-label');
                if(match)(r.progress[file]??=[]).push([Number(match[1]),Number(match[2]),ratio]);
            }
        });
        watch.observe(document.querySelector('#world'),{subtree:true,attributes:true,attributeFilter:['stroke-dasharray']});
        document.querySelector('#files').addEventListener('change',()=>{
            const t0=performance.now();
            const check=()=>{
                if(!r.start&&af.photos.length)r.start=performance.now()-t0;
                const draft=af.photos.filter(x=>x.pending&&x.thumb);
                r.maxDrafts=Math.max(r.maxDrafts,draft.length);
                for(const p of draft)r.drafts[p.name]??=performance.now()-t0;
                for(const p of af.photos)if(!p.pending&&!r.ready.includes(p.name)) r.ready.push(p.name);
                if(!r.all&&af.photos.length&&af.photos.every(p=>p.thumb))r.all=performance.now()-t0;
                if(!af.photos.length||af.imports.size)requestAnimationFrame(check);
                else r.finish=performance.now()-t0;
            };
            requestAnimationFrame(check);
        },{capture:true,once:true});
    }""")
    p.locator('#files').set_input_files([str(i) for i in paths])
    p.wait_for_function('()=>af.imports.size>0&&af.photos.length===12&&progressive.maxDrafts>0',timeout=90000)
    assert p.locator('.photo-card').last.evaluate("e=>e.classList.contains('pending')")
    p.locator('.photo-card').last.dblclick(delay=60,timeout=25000)
    p.wait_for_function("()=>af.pendingFocus?.detail||af.page==='detail'")
    p.screenshot(path=str(folder/'priority.png'))
    p.wait_for_function("()=>af.page==='detail'",timeout=240000)
    report['active']=p.evaluate("af.active.name")
    assert report['active']==paths[-1].name,report
    report['remaining']=p.evaluate("af.photos.filter(p=>p.pending).length")
    print('In detail',report['active'],report['remaining'],'remaining',flush=True)
    wait_render(p,timeout=180000)
    p.screenshot(path=str(folder/'detail.png'))
    p.wait_for_function("()=>!!progressive.finish",timeout=400000)
    saved(p)
    report['trace']=r=p.evaluate('progressive')
    assert r['maxDrafts']>0 and r['all']<r['finish'] and len(r['ready'])==12,r
    assert r['ready'].index(paths[-1].name)<len(paths)//2
    assert len(r['progress'])==len(paths),r['progress']
    for records in r['progress'].values():
        assert records[-1][2]==1
        assert [v[2] for v in records]==sorted(v[2] for v in records)
        assert all(0<n<=total and abs(n/total-ratio)<1e-9 for n,total,ratio in records)
    assert p.locator('#filmstrip button').count()==12
    assert p.evaluate("af.photos.every(p=>!p.pending&&!p.draft&&p.thumb.type==='image/webp'&&p.meta.proxy.format==='rgba32f')")
    assert p.evaluate("af.photos.map(p=>p.name)")==[f.name for f in paths]
    p.keyboard.press('Escape')
    wait_render(p)
    assert p.evaluate("af.page==='board'&&af.active.name===af.photos.at(-1).name")
    # The final import layout may finish while the board is hidden. The
    # selected card must be both rendered AND inside the real viewport on Esc.
    def layout():
        return p.evaluate("""()=>{
            const board=af.board.root.getBoundingClientRect();
            const cards=[...document.querySelectorAll('.photo-card')].map(node=>{
                const r=node.getBoundingClientRect();
                return [r.left-board.left,r.top-board.top,r.right-board.left,r.bottom-board.top]});
            return {cards,w:board.width,h:board.height,deferred:af.board.fitOnReturn};
        }""")
    report['onReturn']=state=layout()
    assert not state['deferred'] and len(state['cards'])==12
    assert all(x>=-1 and y>=-1 and x2<=state['w']+1 and y2<=state['h']+1 and x2>x and y2>y
        for x,y,x2,y2 in state['cards']),state
    p.screenshot(path=str(folder/'return.png'))
    action(p,'hide-inspector')
    p.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    assert layout()['cards']==state['cards']
    action(p,'toggle-inspector')
    wait_render(p)
    assert layout()==state
    clean(p,errors)
    report['errors']=errors
    write_measurement('priority',report)
    print(r,flush=True)
    print('PASS progressive indexing and priority')


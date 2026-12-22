"""Two cameras, GPX and UI regressions on a real packaged build. Synthetic EXIF only."""
from pathlib import Path
import time, argparse, json
from bridgeqa import editor, portable
from metadata_fixtures import fixtures

def ready(p,expr,seconds=45):
    stop=time.monotonic()+seconds
    while time.monotonic()<stop:
        if p.evaluate(expr):
            return
        p.wait_for_timeout(50)
    raise AssertionError((expr, p.locator('#toast').text_content(), p.locator('#dialog').text_content()[:350]))

def attach(p):
    p.locator('#app[data-ready=true]').wait_for(state='attached')
    p.evaluate("""async()=>{window.af=window.AirFrames?.app || (await import('/src/main.js')).app;
        window.shot=(n)=>af.photos.find(x=>x.name.startsWith(n));
        window.projectList=()=>af.board.list().map(x=>x.name);
        window.positions=()=>af.photos.map(x=>[x.x,x.y])}""")

def load(p,root):
    attach(p)
    p.evaluate("()=>af.createProject('Серия 01')")
    p.locator('#files').set_input_files([root/name for name in ['W-004.jpg','W-001.jpg','Local.jpg','Empty.jpg']])
    ready(p,"af.photos.length===4&&!af.imports.size")
    p.locator('#files').set_input_files([root/name for name in ['A-002.jpg','A-003.jpg']])
    ready(p,"af.photos.length===6&&!af.imports.size")
    assert p.evaluate('new Set(af.photos.map(x=>x.sessionId)).size===2')
    assert not p.evaluate('af.errorLog')
    m=p.evaluate("shot('W-001').meta")
    assert m['gps']['courseDeg']==72 and m['azimuth']==190 and m['gps']['altitudeM']==-4.5
    assert m['pitch']==-2.5 and m['focal']==18.3 and 'serial' not in str(m).lower()
    assert p.evaluate("shot('A-002').meta.width===320&&shot('A-002').meta.height===480")
    assert p.evaluate("!shot('Empty').meta.clock&&!shot('Local').meta.gps&&shot('Local').meta.clock.offset===null")

def reload(p):
    pid=p.evaluate('af.project.id')
    p.evaluate('()=>af.saves.flush()')
    p.reload(wait_until='domcontentloaded')
    attach(p)
    p.evaluate("async id=>{if(!af.project)await af.openProject(af.projects.find(x=>x.id===id))}",pid)
    ready(p,'af.project&&!af.imports.size')

def click(p,action,root=''):
    p.locator(root+' [data-action="'+action+'"]').first.click(timeout=5000)

def field(p,root,out):
    def audit(name):
        p.wait_for_timeout(190)
        p.screenshot(path=out/(name+'.png'))
        if name in ('sync','routes','groups','compare'):
            p.locator('#dialog').screenshot(path=out/('dialog-'+name+'.png'),animations='disabled')
        overflows=p.evaluate("""()=>[...document.querySelectorAll('#dialog .modal-content,#dialog .modal-footer,#dialog button:not(.link-item),#dialog label,#dialog .survey-note,#dialog .metadata')].filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+3).map(n=>[n.tagName,n.className,n.clientWidth,n.scrollWidth])""")
        if overflows: print('Layout',name,overflows,flush=True)
    load(p,root)
    before=p.evaluate('positions()')
    click(p,'survey-sort')
    audit('sort')
    click(p,'survey-order-time')
    assert p.evaluate('projectList()')[-2:]==['Local.jpg','Empty.jpg']
    assert p.evaluate('positions()')==before
    click(p,'survey-sort')
    click(p,'board-align','#popover')
    assert p.evaluate('positions()')!=before
    p.evaluate('af.historyStep()')
    assert p.evaluate('positions()')==before
    p.evaluate("af.select([shot('W-001').id,shot('A-002').id],shot('W-001').id)")
    click(p,'project-options')
    click(p,'survey-clocks')
    click(p,'derive-time')
    assert p.input_value('#clockSign')=='-' and p.input_value('#clockSeconds')=='37'
    assert '14:55:01.008+03:00' in p.locator('#clockPreview').inner_text()
    audit('sync')
    click(p,'save-clock')
    assert p.evaluate('projectList()')[:4]==['W-001.jpg','A-002.jpg','A-003.jpg','W-004.jpg']
    assert p.evaluate("af.survey.position(shot('A-002')).seconds")==-37
    p.evaluate('af.historyStep()')
    assert p.evaluate("af.survey.position(shot('A-002')).seconds")==0
    p.evaluate('af.historyStep(true)')
    click(p,'i-meta')
    audit('shot')
    assert '190°' in p.locator('#dialog').inner_text() and '72°' in p.locator('#dialog').inner_text()
    click(p,'sensors')
    audit('sensor')
    assert p.input_value('#sensorW')=='23.3'
    p.fill('#sensorW','23.2')
    p.click('#saveProfile')
    assert p.evaluate("Object.values(af.project.survey.sensors)[0].width")==23.2
    p.evaluate('af.historyStep()')
    p.locator('#tracksInput').set_input_files([root/'walk-1.0.gpx',root/'walk-1.1.gpx'])
    ready(p,"af.survey.tracks.length===2&&!af.imports.size&&!!document.querySelector('#trackBreakdown')")
    audit('routes')
    assert p.evaluate('af.survey.tracks.every(t=>t.count===6&&t.segments.length===2&&t.rejected===0)')
    assert p.evaluate("!af.survey.position(shot('W-004')).gps&&!af.survey.position(shot('Local')).gps")
    assert p.evaluate("af.survey.position(shot('W-001')).gps.source")== 'exif'
    pos=p.evaluate("af.survey.position(shot('A-003'))")
    assert pos['gps']['source']=='gpx-interpolated' and pos['gps']['estimated']
    assert abs(pos['gps']['latitude']-50.25012190)<1e-7 and pos['gps']['courseDeg']==270
    p.uncheck('#trackEnabled')
    click(p,'route-apply')
    assert p.evaluate("!af.survey.position(shot('A-003')).gps")
    p.evaluate('af.historyStep()')
    assert p.evaluate("af.survey.position(shot('A-003')).gps?.source==='gpx-interpolated'")
    click(p,'project-options')
    click(p,'survey-groups')
    click(p,'suggest')
    audit('groups')
    assert p.evaluate("shot('A-003').association.status==='suggested'&&shot('A-003').association.referencePhotoId===shot('W-001').id")
    click(p,'visual-match')
    ready(p,"!document.querySelector('[data-action=visual-match]').disabled")
    audit('compare')
    click(p,'confirm-link')
    assert p.evaluate("shot('A-002').association.status==='confirmed'")
    click(p,'exclude-link')
    assert p.evaluate("shot('A-003').association.status==='excluded'")
    click(p,'suggest')
    assert p.evaluate("shot('A-003').association.status==='excluded'&&shot('A-002').association.status==='confirmed'")
    p.select_option('#linkFilter','excluded')
    p.select_option('#linkTarget',p.evaluate("shot('W-004').id"))
    click(p,'confirm-link')
    assert p.evaluate("shot('A-003').association.referencePhotoId===shot('W-004').id")
    p.keyboard.press('Escape')
    reload(p)
    assert p.evaluate("af.survey.position(shot('A-002')).seconds===-37&&af.survey.position(shot('A-002')).corrected.wall.endsWith('55:01')")
    assert p.evaluate("af.survey.tracks.length===2&&shot('A-003').association.referencePhotoId===shot('W-004').id")
    assert p.evaluate("af.survey.position(shot('A-003')).gps.courseDeg===270")
    assert p.evaluate('positions()')==before
    assert p.evaluate('af.survey.sort')=='time'
    for width,height in [(412,740),(1180,660)]:
        p.set_viewport_size({'width':width,'height':height})
        for key in ['clocks','sensors','groups','routes']:
            p.evaluate("key=>af.survey.action(key)",key)
            await_label=key+'-'+str(width)
            await_selector='#dialog[open]'
            p.locator(await_selector).wait_for()
            audit(await_label)
            p.keyboard.press('Escape')
    print('OK · camera pair, mixed timeline, undo, profiles, GPX 1.0 + 1.1, neighbour proposals, local visual test, manual reassignment, restart')

if __name__=='__main__':
    arg=argparse.ArgumentParser()
    arg.add_argument('out',type=Path)
    arg.add_argument('--native',action='store_true')
    arg.add_argument('--html',type=Path)
    a=arg.parse_args()
    a.out.mkdir(exist_ok=True,parents=True)
    with portable(a.html) if a.html else editor(a.native) as p:
        p.on('pageerror',lambda e:print('Browser error',str(e)[:320],flush=True))
        try:
            field(p,fixtures(a.out/'fixtures'),a.out)
        except Exception:
            p.screenshot(path=a.out/'failure.png')
            raise

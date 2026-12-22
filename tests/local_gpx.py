"""Local-only parsing, UTC correction, scoped sessions and bad fixes on a live editor."""
from pathlib import Path
import argparse
from urllib.parse import urlparse
from bridgeqa import editor
from field_workflow import load,ready,reload,click
from metadata_fixtures import fixtures,picture


def check_track(page):
    report=page.evaluate("""async()=>{
        const {parseTrack,trackBlob,buildTrackIndex,matchTrack}=await import('/src/metadata/gpx.js');
        const time='2026-10-04T08:30:';
        const start=Date.parse(time+'00Z');
        const point=(s,x='1.2',extra='',zone='Z')=>'<trkpt lat="'+x+'" lon="1.2"><time>'+
            time+('0'+s).slice(-2)+zone+'</time>'+extra+'</trkpt>';
        const wrap=content=>'<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" xmlns:x="urn:track">'+
            '<trk><name>private</name><trkseg>'+content+'</trkseg></trk></gpx>';
        const read=(xml,id='local',signal,progress)=>parseTrack(new File([xml],'private.gpx'),id,signal,progress);
        const ext='<extensions><x:latitude>70</x:latitude><x:time>2010</x:time><x:speed>1.5</x:speed>'+
           '<x:accuracy>4.6</x:accuracy><x:course>350</x:course></extensions>';
        const xml=wrap(point(0,'1.2',ext)+point(2,'1.20002',ext)+point(3,'1.2','<fix>none</fix>')+
           point(6)+point(8,'100')+point(10)+point(12,'')+point(13,'1.2','','')+point(15)+
           point(16,'-45')+point(17)+point(18,'1.2','<hdop>1.1</hdop>')+
           '<x:trkpt lat="2" lon="4"><x:time>'+time+'58Z</x:time></x:trkpt>');
        const track=await read(xml);
        const runs=buildTrackIndex([track]),at=t=>matchTrack(runs,start+t*1000);
        const repeat=await parseTrack(trackBlob([track]),'again');
        const bad=[wrap(point(3,'NaN')),wrap(point(4,'1000')),wrap(point(0,'1.2','','')),
            '<!DOCTYPE gpx SYSTEM "https://example.invalid/never">'+xml,'<gpx>',xml.replace('version="1.1"','version="2.0"')];
        let rejected=0;
        for(const s of bad){try{await read(s)}catch(e){rejected++}}
        const abort=new AbortController();let cancelled=false;
        try{await read(wrap(point(0).repeat(1700)),'abort',abort.signal,()=>abort.abort())}
        catch(e){cancelled=e.name==='AbortError'}
        const gpx=await trackBlob([track]).text();
        return {count:track.count,skipped:track.rejected,sections:track.segments.length,
            samples:[-1,3,4,8,11,14,16,19,58].map(at),sample:at(0),mix:at(1),
            rejected,cancelled,clean:!gpx.includes('private'),repeated:repeat.count};
    }""")
    assert report['count']==report["repeated"]==8 and report['skipped']==4 and report['sections']==4,report
    assert not any(report['samples']) and report['cancelled'] and report['clean'],report
    assert report['sample']['latitude']==1.2 and report['sample']['accuracyM']==4.6
    assert report['mix']['speedMps']==1.5 and report['mix']['accuracyM'] is None
    assert report['mix']['courseDeg']==350 and report['rejected']==6
    print('PASS GPX namespaced extensions, invalid fixes, outliers, cancellation and no external references')


def check_sessions(p,root):
    load(p,root)
    picture(root/'A-004.jpg','pentax','2026:12:19 14:55:17',zone=None)
    p.locator('#files').set_input_files(root/'A-004.jpg')
    ready(p,'af.photos.length===7&&!af.imports.size')
    sid=p.evaluate("shot('A-004').sessionId")
    def edit(session=''):
        p.evaluate("af.survey.action('clocks')")
        p.select_option('#clockCamera','pentax-k-3-mark-iii-monochrome')
        p.select_option('#clockSession',session)
    def pos(key):
        return p.evaluate('key=>af.survey.position(shot(key))',key)
    edit()
    p.select_option('#clockSign','-')
    p.fill('#clockSeconds','37')
    click(p,'save-clock')
    assert pos('A-004')['utcMs'] is None
    edit(sid)
    p.fill('#clockSeconds','5')
    p.fill('#clockZone','+14:01')
    click(p,'save-clock')
    assert p.is_visible('#timeForm')
    p.fill('#clockZone','+03:00')
    click(p,'save-clock')
    p.locator('#tracksInput').set_input_files(root/'walk-1.1.gpx')
    ready(p,'af.survey.tracks.length===1&&!af.imports.size')
    click(p,'route-apply')
    for _ in range(2):
        reload(p)
        a,b=pos('A-002'),pos('A-004')
        assert a['seconds']==-37 and a['corrected']['wall'].endswith('55:01')
        assert b['seconds']==-5 and b['original']['offset'] is None and b['corrected']['offset']==180
        assert b['gps']['source']=='gpx-interpolated' and b['corrected']['wall'].endswith('55:12')
    edit(sid)
    click(p,'reset-clock')
    click(p,'save-clock')
    assert pos('A-004')['seconds']==-37 and pos('A-004')['gps'] is None
    p.evaluate('af.historyStep()')
    assert pos('A-004')['seconds']==-5 and pos('A-004')['gps']['estimated']
    assert not p.evaluate('af.errorLog')
    print('PASS separate sessions, invalid UTC, preview, reset, undo and two reloads')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    with editor() as p:
        external=[]
        origin=urlparse(p.url).netloc
        def intercept(route):
            u=urlparse(route.request.url)
            if u.scheme in ('http','https') and u.netloc!=origin:
                external.append(u.netloc)
                route.abort()
            else:
                route.continue_()
        p.route('**/*',intercept)
        check_track(p)
        check_sessions(p,fixtures(args.output))
        assert not external,external

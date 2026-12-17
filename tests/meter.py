"""Sample the whole Chromium process tree with PSS and the page heap with CDP."""
import threading,time
import psutil

class Meter:
    def __init__(self,p):
        self.client=p.context.new_cdp_session(p)
        self.client.send('Performance.enable')
        self.proc=psutil.Process()
        self.start=time.monotonic()
        self.run=True;self.phase='start'
        self.samples=[]
        self.processes=[]
        self.thread=threading.Thread(target=self.sample,daemon=True)
        self.thread.start()
    def sample(self):
        while self.run:
            total=rss=n=0
            for child in self.proc.children(recursive=True):
                try:
                    if 'chrom' not in child.name().lower():continue
                    info=child.memory_full_info()
                    total+=info.pss;rss+=info.rss;n+=1
                except psutil.Error:pass
            self.processes.append(dict(t=round(time.monotonic()-self.start,2),phase=self.phase,pss=total,rssSum=rss,processes=n))
            time.sleep(.8)
    def heap(self,name,**extra):
        usage=self.client.send('Runtime.getHeapUsage')
        trace={i['name']:i['value'] for i in self.client.send('Performance.getMetrics')['metrics']}
        record={**usage,**{k:trace[k] for k in ['JSHeapUsedSize','Documents','Nodes','JSEventListeners','LayoutCount']},
            'phase':name,'t':round(time.monotonic()-self.start,2),**extra}
        self.samples.append(record)
        return record
    def collect(self,name):
        self.client.send('HeapProfiler.collectGarbage')
        result=self.heap(name)
        print('CDP',name,'JS used',round(result['usedSize']/1048576,2),'MiB',flush=True)
        return result
    def finish(self):
        self.run=False;self.thread.join(2)
        return {'samples':self.samples,'chromium':self.processes,'peakPSS':max(d['pss'] for d in self.processes),
          'peakRSSsum':max(d['rssSum'] for d in self.processes),'peakCDPJS':max(d['usedSize'] for d in self.samples)}


from session import *
import sys
with browser('tests/lab.html') as (p,errors):
    data=p.evaluate("async()=>(await import('/tests/effects.js')).test()")
    data['errors']=errors
    write_measurement(sys.argv[1] if len(sys.argv)>1 else 'effects',data)
    print('Controls',len(data['effects']),'unchanged',data['fails'],'math',data['math'],'exposure',data['stopError'],'pivot',data['pivot'])
    print('Tone reversals',len(data['reversals']),data['reversals'][:6])
    assert not errors and not data['fails'] and not data['reversals'] and max(data['pivot'],data['stopError'])<1e-6


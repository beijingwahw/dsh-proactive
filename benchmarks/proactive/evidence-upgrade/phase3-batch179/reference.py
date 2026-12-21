"""Known B175 histories. Independent formula and adversarial answer checks."""
from copy import deepcopy
import subprocess,json
import oracle179 as o
from decision179 import score_audit,build
from native179 import HERE,BASE,read,sha
import score175

def main():
    source=BASE/'phase3-batch175'
    raw=read(source/'inputs.json')
    originals=read(source/'protocol.json')['sources']
    inputs=dict(raw,dates=[s['dates'] for s in originals])
    # This script is a separate process. Bind the old archive for both
    # independent oracles without altering any historical source files.
    o.trace=score175.trace
    o.DESIGN['sources']=[dict(hash=sha(x)) for x in originals]
    output=subprocess.check_output(['node','--import','tsx',HERE/'reference.mjs'],cwd=HERE.parents[3])
    last=None
    faults=0
    for line in output.splitlines():
        x=json.loads(line)
        mode,i,r=x['mode'],x['i'],x['r']
        if i!=last:
            pre=[o.trace(f'traces/{i}-{k}-random.json.gz')['days'] for k in range(4)]
            logs=[o.trace(f'native/{i}-{k}-never.json.gz') for k in range(4)]
            ctx=build(i,inputs,pre,logs,r['root'])
            last=i
        result=score_audit(ctx,mode,r,logs[0])
        if mode=='width' and i==2:
            assert result['reads']==1 and result['sign']=='never'
            for name in ('answer','day','site','binding','probability','action','bound','price',
                         'prior','version','future','margin','choice','sign','scope','key'):
                bad=deepcopy(r)
                first=bad['log'][0]
                plan=first['plan']
                if name=='answer':first['result']['hit']=not first['result']['hit']
                if name=='day':first['result']['day']+=1
                if name=='site':first['result']['site']^=1
                if name=='binding':first['result']['binding']='a'*64
                if name=='probability':plan['probabilities'][0]=None
                if name=='action':plan['behavior'][-1]=1
                if name=='bound':plan['upper']+=1
                if name=='price':bad['spent']=0
                if name=='prior':bad['frequencies'][0]+=1
                if name=='version':plan['version']='old'
                if name=='future':plan['conditional'][0]['value']+=.2
                if name=='margin':plan['menu'][0]['value']-=1
                if name=='choice':bad['choice']='support'
                if name=='sign':bad['certificate']='support'
                if name=='scope':bad['scope']='b'*64
                if name=='key':first['decision']='c'*64
                else:first['decision']=sha(plan)
                try:score_audit(ctx,mode,bad,logs[0])
                except AssertionError:faults+=1
                else:raise AssertionError(name)
    assert faults==16 and len(output.splitlines())==24
    print('Verified 24 historical trees and rejected 16 counterfeit audits.')

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

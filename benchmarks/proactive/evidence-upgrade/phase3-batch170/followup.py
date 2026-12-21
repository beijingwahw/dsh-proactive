"""Post-hoc scoring of the frozen two-date forecasts, no refitting.
Computed separately from primary contrasts. No support for off-policy estimates."""
from math import fsum,log
from types import SimpleNamespace
from pathlib import Path
import runpy,sys,json
from corpus import HERE,MODES,read
from transition_oracle import Reference,check
scorer=SimpleNamespace(**runpy.run_path(str(HERE/'score.py')))


def truth(case,i):
    x,y=case['values'][i]
    return 2*int(x<=1000)+int(y<=1000)


def panel(k,mode,cases):
    trace=scorer.trace(k,mode)
    pair=[]
    decisions=[]
    errors=[]
    for i in range(64,96,2):
        plan=json.loads(trace['days'][i]['admission'])['plan']
        w=plan['window']
        u=w['candidates']
        baseline=u[w['greedy']]
        taken=u[w['chosen']]
        assert w['horizon']==2
        decisions.append(dict(day=i,fromStream=baseline['selected'],toStream=taken['selected'],
            changed=w['greedy']!=w['chosen'],modelGain=taken['value']-baseline['value'],
            sacrifice=baseline['now']-taken['now']))
        tomorrow=json.loads(trace['days'][i+1]['admission'])['plan']['quotes']
        for j,(m,case) in enumerate(zip(w['tables'],cases,strict=True)):
            a,b=truth(case,i),truth(case,i+1)
            flat=sum(m,[])
            assert min(flat)>0 and abs(fsum(flat)-1)<1e-10
            pair.append((fsum((v-int(t==4*a+b))**2 for t,v in enumerate(flat)),-log(m[a][b])))
            sample=trace['days'][i]['state']['samples'][j]
            def compatible(z):
                f=sample['role']
                bit=lambda k:bool(z & (2>>k))
                return bit(f)==sample['hit'] and (sample['disclosed'] is None or bit(1-f)==sample['disclosed'])
            assert compatible(a)
            # Condition the opening table on exactly what was learned. This must
            # give the next admission, even when the inspection did not redirect.
            q=[fsum(r[t] for z,r in enumerate(m) if compatible(z)) for t in range(4)]
            predicted=[x/fsum(q) for x in q]
            check(tomorrow[j]['joint'],predicted)
            errors.append(max(abs(x-y) for x,y in zip(tomorrow[j]['joint'],predicted)))
    return dict(changes=sum(r['changed'] for r in decisions),predictedGain=fsum(r['modelGain'] for r in decisions),
                immediateCost=fsum(r['sacrifice'] for r in decisions),plans=decisions,
                brier=fsum(r[0] for r in pair)/len(pair),nll=fsum(r[1] for r in pair)/len(pair),
                n=len(pair),maxError=max(errors))


def main():
    data=read(HERE/'inputs.json')
    out={}
    for mode in ('temporal','iid'):
        details=[panel(k,mode,data['cases'][k::4]) for k in range(4)]
        avg={f:fsum(p[f] for p in details)/4 for f in ['brier','nll']}
        total={f:fsum(p[f] for p in details) for f in ['n','changes','predictedGain','immediateCost']}
        print(mode,avg,total,'max error',max(p['maxError'] for p in details))
        out[mode]=dict(**avg,**total,details=details)
    scorer.emit('followup',dict(postHoc=True,pairedForecasts=out))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

"""Independent counterfactual simulation. Rebuild every forecast from visible labels."""
import sys, json, subprocess
from math import fsum
from native179 import HERE,read,trace,initial,update,signal,posterior,counts,outcome,UTILITY,check

def main():
    rows=json.loads(subprocess.check_output(['node','--import','tsx',HERE/'twins.mjs'],cwd=HERE.parents[3]))
    inputs=read(HERE/'inputs.json')
    i=inputs['eligible'].index(5)
    assert len(rows)==4
    totals=[]
    for k,r in enumerate(rows):
        c=inputs['cases'][4*i+k]
        pre=trace(f'traces/{i}-{k}-random.json.gz')['days'][32:]
        direct=trace(f'native/{i}-{k}-never.json.gz')['days']
        seq=[d['state']['samples'][0] for d in pre]+[d['w']['sample'] for d in direct]
        assert c['values'][99][k%2]==1228 and c['values'][97][k%2]==944
        scores={}
        for name in ['visible','actual','other']:
            model=initial('temporal')
            masks=[]
            for s in seq:
                model=update('temporal',model,s)
                masks.append(signal(s))
            reads=hits=reward=0
            assert len(r[name])==16
            for j,step in enumerate(r[name]):
                first=int(fsum(q[1] for q in model)>fsum(q[2] for q in model)+1e-12)
                law=posterior(counts(masks),False)['law']
                value=fsum(p*(a-b) for p,a,b in zip(law,UTILITY[first+2],UTILITY[first],strict=True))
                paid=j%2 and name!='visible' and value>1e-10
                act=first+2*int(paid)
                assert step['action']==act
                truth=c['values'][96+j][:]
                if name=='other' and j==3:truth[k%2]=944
                z=2*int(truth[0]<=1000)+int(truth[1]<=1000)
                fact,sample,points=outcome(z,act,c['draws'][96+j][1])
                check(fact,step['fact'])
                if name=='visible' and j==3:
                    assert fact['chosen']!=k%2
                    changed=z^(2>>(k%2))
                    assert outcome(changed,act,fact['draw'])[0]==fact
                model=update('temporal',model,dict(sample,disclosed=None))
                masks.append(signal(sample))
                reward+=points
                hits+=int(fact['hit'])
                reads+=int(paid)
            scores[name]=dict(reads=reads,hits=hits,tenths=reward)
        totals.append(scores)
    def difference(k):
        return sum(t[k]['tenths']-t['visible']['tenths'] for t in totals)/10
    a,b=difference('actual'),difference('other')
    assert a==-9.6 and b>0
    # A rule observing only the common history chooses support with the
    # same probability q in both environments. Regrets are -a*q, b*(1-q).
    report=dict(synthetic=True,source=5,date='2026-12-03',site=0,original=1228,replacement=944,
                actual=a,alternative=b,panels=totals,minimaxSupportProbability=b/(b-a),
                minimaxRegret=-a*b/(b-a))
    out=HERE/'twins.json'
    if sys.argv[1:]==['--record']:
        with out.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(out),report)
    print('Two worlds, same direct feedback:',a,b,report['minimaxRegret'])

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

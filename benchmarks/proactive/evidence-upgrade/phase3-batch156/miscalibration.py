"""Diagnostic only. Conditional on the common first ten reads, enumerate every
assignment of the remaining bits, then expose all forecast permutations under
the equal-odds null with the observed count. No deployment inference."""
from collections import Counter
from itertools import product
from links import read,HERE
from audit import variables,labels,sign
import sys,re,hashlib,json

def assess():
    p=read('jobs')[0]['input']
    ext=read('query')['input']
    p['available'].extend(ext['available'])
    truth=labels()
    for op,v in read('inventory')['entries'].items():
        raw=(HERE/'archive'/(op+'.json')).read_bytes()
        assert hashlib.sha256(raw).hexdigest()==v['sha']
        ms=int(re.search(r'(?m)^responseTime: (\d+)',json.loads(raw)['raw'])[1])
        truth[op]=(v['revision'],ms*2000//v['normalizer']<=1000)
    lo,hi,keys,ops,w,probs=variables(p,truth)
    assert lo==hi
    rows={r['trace']['method']:r['trace']['transcript'] for r in read('threshold')[:5]}
    common=[s['next'] for s in rows['width'][:10]]
    assert all([s['next'] for s in rows[m][:10]]==common for m in ('forecast','threshold'))
    start=lo+sum(w[x['revision']]*truth[x['operation']][1] for x in common)
    remaining=tuple(sorted(set(keys)-{x['revision'] for x in common}))
    assert len(remaining)==14 and start==525 and all(w[k]==-105 for k in remaining)
    def policy(bits,m):
        rest=list(remaining)
        level=start//105
        order=[]
        while sign(level-len(rest),level)=='inconclusive':
            if m=='width':k=rest[0]
            else:
                ranking=sorted(rest,key=lambda k:(probs[k] if m=='threshold' else -probs[k],k))
                k=min(ranking[max(0,len(rest)-level-1):min(len(rest),len(rest)-level+1)])
            rest.remove(k)
            order.append(k)
            level-=bits[k]
        verdict=sign(level-len(rest),level)
        assert verdict==sign(5-sum(bits.values()),5-sum(bits.values()))
        return order
    actual={k:int(truth[ops[k]][1]) for k in remaining}
    methods=['width','threshold','reversed']
    real={m:policy(actual,m) for m in methods}
    for m in methods[:2]:assert real[m]==[x['next']['revision'] for x in rows[m][10:-1]]
    results={k:Counter() for k in ['conditional','all','forecast','reversed']}
    for outcome in product((0,1),repeat=len(remaining)):
        bits=dict(zip(remaining,outcome))
        delta=len(policy(bits,'width'))-len(policy(bits,'threshold'))
        results['all'][delta]+=1
        if sum(outcome)==sum(actual.values()):results['conditional'][delta]+=1
        for m in ('forecast','reversed'):
            mass=1
            for k,y in bits.items():
                mass*=probs[k] if bool(y)==(m=='forecast') else 1024-probs[k]
            results[m][delta]+=mass
    report={}
    gain=len(real['width'])-len(real['threshold'])
    for m,c in results.items():
        total=sum(c.values())
        if m in ('forecast','reversed'):assert total==1024**len(remaining)
        avg=sum(v*n for v,n in c.items())/total
        report[m]=dict(expectedSaved=round(avg,8),chanceAtLeastObserved=round(sum(n for v,n in c.items() if v>=gain)/total,8),
                       minSaved=min(c),maxSaved=max(c))
    brier={m:round(sum((p-actual[k])**2 for k,p in pred.items())/len(actual),8)
           for m,pred in [('forecast',{k:probs[k]/1024 for k in remaining}),('uniform',{k:.5 for k in remaining})]}
    return dict(diagnostic=True,remaining=len(remaining),positives=sum(actual.values()),observedAdditionalReads={k:len(v) for k,v in real.items()},
                brier=brier,assignments=sum(results['all'].values()),fixedCountAssignments=sum(results['conditional'].values()),laws=report)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('invalid arguments')
    out=assess()
    if sys.argv[1:]:
        with (HERE/'diagnosis.json').open('x',newline='\n') as f:json.dump(out,f,indent=2)
    else:assert out==read('diagnosis')
    print(out)

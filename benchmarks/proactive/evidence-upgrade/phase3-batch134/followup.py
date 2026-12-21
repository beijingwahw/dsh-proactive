"""Pre-specified one-write contrast. Restore the full policy at a purchase.
Remove its extra label alone, retaining the evidence of the action choice.
Future inputs and draws fixed. Never sum these as a whole-policy effect.
"""
from pathlib import Path
from math import fsum
import gzip,json,sys,copy
import verify as v

here=Path(__file__).resolve().parent

def future(c,worlds,anchor,checkpoint,i,omit):
    state=copy.deepcopy(checkpoint)
    mass=None
    result=[]
    end=min(i+16,96)
    for j in range(i,end):
        y=[0<=x<=1000 for x in c['values'][j]]
        paid=j%4==0
        first=int(c['coins'][(j-32)//4]>=v.GRID//2) if paid else v.first(v.old.predictor(worlds,mass),v.first(anchor))
        p=v.L if paid and not y[first] else v.H
        picked=first^int(c['draws'][j][1]>=v.GRID*p)
        labels=[None,None]
        labels[picked]=y[picked]
        extra=paid and first!=picked
        hide=omit and j==i and extra
        if extra and not hide:labels[first]=y[first]
        result.append([first,picked,int(y[picked])])
        _,mass=v.step(worlds,state,labels,first if hide else None)
    return result

def evaluate():
    spec=v.inputs.spec()
    data=json.loads((here/'inputs.json').read_bytes())
    worlds=v.old.states(False)
    report=[]
    for c in data['cases']:
        with gzip.open(here/'traces'/(c['key']+'-full.json.gz')) as f:t=json.load(f)
        start=t['checkpoints'][0]
        anchor=start['anchor']
        state=v.init('full',start['weights'])
        for i,w in enumerate(t['windows'][32:],32):
            a=json.loads(w['receipt'])
            if a['enable']:
                p=a['retention']
                actual=future(c,worlds,anchor,state,i,False)
                omitted=future(c,worlds,anchor,state,i,True)
                assert actual[0]==omitted[0]
                first,picked,hit=actual[0]
                extra=first!=picked
                for d,(j,k,y) in enumerate(actual):
                    orig=t['windows'][i+d]
                    assert orig['result']['labels'][k]==bool(y)
                    assert json.loads(orig['receipt'])['retention']['first']==j
                    assert orig['saved']['records'][0]['decision']['chosenModel']==v.S[k]
                    if d%4==0:assert actual[d]==omitted[d]
                if not extra:assert actual==omitted
                pred=v.memory('select',p,0,95-i,state,worlds)['branches'][hit]['lift'] if extra else [0.]*(len(actual)-1)
                changes=[int(x[0]!=z[0]) for x,z in zip(actual[1:],omitted[1:])]
                delta=[x[2]-z[2] for x,z in zip(actual[1:],omitted[1:])]
                assert len(delta)==len(pred)
                report.append(dict(key=c['key'],source=next(x['source'] for x in spec['cases'] if x['key']==c['key']),
                  day=i-32,extra=extra,prediction=pred,realized=delta,changes=changes))
            _,mass=v.step(worlds,state,w['result']['labels'])
            if i%32==31:v.check(mass,t['checkpoints'][i//32]['weights'])
    def summarize(rows,n):
        return dict(count=len(rows),redirects=sum(x['extra'] for x in rows),
            positivePredictions=sum(fsum(x['prediction'][:n])>1e-12 for x in rows),
            forecast=fsum(fsum(x['prediction'][:n]) for x in rows),
            changes=sum(sum(x['changes'][:n]) for x in rows),
            total=sum(sum(x['realized'][:n]) for x in rows),
            positive=sum(sum(x['realized'][:n])>0 for x in rows),
            negative=sum(sum(x['realized'][:n])<0 for x in rows))
    out={}
    assert len(report)==len(data['cases'])*16
    for h in [3,15]:
        rows=[x for x in report if len(x['realized'])>=h]
        out[str(h)]=dict(pooled=summarize(rows,h),short=summarize(rows,3),
            bySource={str(k):summarize([r for r in rows if r['source']==k],h) for k in data['eligible']},
            bySignal={str(j):summarize([r for r in rows if r['extra'] and (fsum(r['prediction'][:h])>1e-12)==j],h) for j in [False,True]})
    return dict(summary=out,records=report)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=evaluate()
    file=here/'followup.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and result==json.loads(file.read_bytes())
    print([r['pooled'] for r in result['summary'].values()])

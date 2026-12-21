"""Local intervention: change one paid role only at each logged prefix.
Integrate the next two native action draws exactly on exogenous inputs.
This is not the value of a policy deployed on a different sequence.
"""
import sys,json,gzip
from pathlib import Path
from math import fsum,log
from importlib.util import spec_from_file_location,module_from_spec

here=Path(__file__).resolve().parent
spec=spec_from_file_location('value_scorer',here/'verify.py')
v=module_from_spec(spec)
spec.loader.exec_module(v)


def diagnose(c,t,record):
    worlds=v.old.states(False)
    m=[1/len(worlds)]*len(worlds)
    for i,w in enumerate(t['windows']):
        a=json.loads(w['receipt'])
        y=[int(0<=n<=1000) for n in c['values'][i]]
        picked=record['path'][i][2]
        labels=[None,None]
        labels[picked]=bool(y[picked])
        if a['enable']:
            k=v.S.index(a['ordered'][0])
            labels[k]=bool(y[k])
        assert labels==w['result']['labels']
        if i>=32 and i%4==0:
            p=a['comparison']
            v.check(p['shadow'],v.old.predictor(worlds,m))
            # In this environment neither file depends on actions.
            z=[int(0<=n<=1000) for n in c['values'][i+1]]
            def goal(q):
                return v.H*z[q]+(1-v.H)*z[1-q]
            def next_choice(obs):
                after=v.old.predictor(worlds,v.old.posterior(worlds,m,obs))
                f,s=p['anchor'],p['shadow']
                wf=(1-p['weight'])*v.old.observe(f,obs)
                ws=p['weight']*v.old.observe(s,obs)
                joint=[(b*wf+d*ws)/(wf+ws) for b,d in zip(f,after)]
                return v.first(joint,p['reference'])
            next_receipt=json.loads(t['windows'][i+1]['receipt'])
            assert next_choice(labels)==v.S.index(next_receipt['ordered'][0])
            paired=next_choice(list(map(bool,y)))
            now=[];future=[];partial=[]
            for role in (0,1):
                single=[None,None]
                single[role]=bool(y[role])
                same=v.H if y[role] else v.L
                partial.append(next_choice(single))
                now.append(same*y[role]+(1-same)*y[role^1])
                future.append(same*goal(partial[-1])+(1-same)*goal(paired))
            assert abs(now[0]-now[1])<1e-12
            q=a['probabilities']['inspect:s0']
            gap=future[0]-future[1]
            v0,v1=a['value']['options']
            # The unconditional next forecast is independent of which
            # observation is bought. Only changed next orders can pay.
            base=v.old.predictor(worlds,[(23*x+1/len(m))/24 for x in m])
            unconditional=[a*(1-p['weight'])+b*p['weight'] for a,b in zip(p['anchor'],base)]
            optionValue=[o['next']-v.next_value(unconditional) for o in (v0,v1)]
            assert min(optionValue)>-1e-10
            gain=(q-.5)*(v0['net']-v1['net'])
            assert gain>=-1e-10
            yield dict(index=i,actualRole=k,probability=q,preferred=p['preferred'],
                optionValue=optionValue,twoLabels=paired,oneLabel=partial,now=now,next=future,
                observedChangePossible=abs(gap)>1e-12,forecastGain=gain,conditionalGain=10.5*(q-.5)*gap,
                scoreDifference=v0['net']-v1['net'],forecastChosenNext=a['value']['options'][k]['next'],
                observedNext=record['path'][i+1][3],truthNow=y,truthNext=z)
        m=v.old.posterior(worlds,m,labels)


def summarize(rows):
    def block(items):
        n=len(items)
        return dict(n=n,tilted=sum(z['probability']!=.5 for z in items),
            differentAction=sum(len(set(z['oneLabel']+[z['twoLabels']]))>1 for z in items),
            nonzero=sum(z['observedChangePossible'] for z in items),
            noOption=sum(max(z['optionValue'])<1e-10 for z in items),
            predictedBoth=sum(min(z['optionValue'])>1e-10 for z in items),
            averageFairValue=fsum(sum(z['optionValue'])/2 for z in items)/n,
            wins=sum(z['conditionalGain']>1e-12 for z in items),
            losses=sum(z['conditionalGain']< -1e-12 for z in items),
            predicted=fsum(z['forecastGain'] for z in items),conditional=fsum(z['conditionalGain'] for z in items),
            predictedNext=fsum(z['forecastChosenNext'] for z in items),nextHits=sum(z['observedNext'] for z in items))
    flat=[e for r in rows for e in r['events']]
    result=block(flat)
    result['bySource']={str(i):block([e for r in rows if r['source']==i for e in r['events']])
        for i in sorted({r['source'] for r in rows})}
    return result


def run():
    data,_=v.load()
    s=json.loads((here/'scores.json').read_bytes())
    rows=[]
    for c,r in zip(data['cases'],s['paths'],strict=True):
        assert c['key']==r['key']
        with gzip.open(here/'traces'/(c['key']+'-value.json.gz')) as f:t=json.load(f)
        events=list(diagnose(c,t,r['scores']['value']))
        assert len(events)==16
        rows.append(dict(key=c['key'],source=r['source'],events=events))
    merged=summarize(rows)
    assert merged['nextHits']==s['pooled']['value']['nextHits']
    print(merged)
    return dict(postHoc=True,conditionalTwoWindowOnly=True,summary=merged,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    file=here/'local.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==out

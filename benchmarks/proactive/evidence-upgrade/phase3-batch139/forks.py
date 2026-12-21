"""Post-hoc local interventions on archived external revisions only.

At the first decision fork choose reference, rival without charging its
first miss, or rival with that charge. From the next step use the frozen
continuation law for that path. Never add effects of overlapping forks.
"""
from pathlib import Path
from math import fsum
from collections import Counter
import json,sys,gzip,importlib.util

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('offline',HERE/'verify.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
worlds=v.old.states(False)
H,L,G=v.H,v.L,v.GRID
rate=2*H-1


def inspect(case,mode,trace,source):
    Y=[[int(0<=x<=1000) for x in pair] for pair in case['values']]
    reference=v.first(trace['checkpoints'][0]['anchor'])
    start=trace['checkpoints'][0]['weights']
    assert v.first(v.old.predictor(worlds,start))==reference
    def step(i,model,force=None,waive=False):
        state,w,n=model
        q=v.old.predictor(worlds,w)
        ref=reference
        alt=v.first(q,ref)
        coin=case['coins'][(i-32)//4] if i%4==case['phase'] else None
        p=lambda j:q[3]+H*q[2-j]+(1-H)*q[1+j]
        gain=p(alt)-p(ref)
        cell=None
        k=ref
        if coin is not None:k=int(coin>=G//2)
        elif alt!=ref and n:
            stay=v.first(v.old.predictor(worlds,state['states'][0]),ref)
            cell=3*int(stay==alt)+int(gain>=.05-1e-12)+int(gain>=.15-1e-12)
            if mode=='fixed' and gain-.1*(1-p(alt))>1e-12:k=alt
            if mode=='calibrated' and (v.TABLE[cell]['calibrated'] or 0)>1e-12:k=alt
        if force is not None:
            assert cell is not None
            k=force
        paid=coin is not None
        y=Y[i]
        j=k^int(case['draws'][i][1]>=G*(L if paid and not y[k] else H))
        labels=[None,None]
        labels[j]=bool(y[j])
        if paid:labels[k]=bool(y[k])
        charge=int(not paid and k!=ref and not y[j] and not waive)
        assert n>=charge
        nxt=state.copy()
        _,mass=v.step(worlds,nxt,labels)
        return (nxt,mass,n-charge),dict(k=k,picked=j,cell=cell,labels=labels,gain=gain,
            hit=y[j],contrast=0 if paid else y[k]-y[ref],charge=charge,probabilities=nxt['probabilities'])

    model=(v.init(mode,start),start,4)
    def rollout(t,k,waive=False):
        m=model
        path=[]
        for i in range(t,96):
            m,event=step(i,m,k if i==t else None,i==t and waive)
            path.append(event)
        return path
    rows=[]
    for i in range(32,96):
        window=trace['windows'][i]
        action=json.loads(window['receipt'])
        nxt,chosen=step(i,model)
        b=action['reserve']
        assert b['first']==chosen['k'] and b['reference']==reference and b['before']['remaining']==model[2]
        assert chosen['hit']==int(window['saved']['records'][0]['verdict']['goalAchieved'])
        assert chosen['labels']==window['result']['labels']
        assert chosen['charge']==window['result']['debit']['charge']
        v.check(window['result']['retained']['probabilities'],chosen['probabilities'])
        if mode=='calibrated':assert chosen['cell']==b['advantage']['bin']
        if chosen['cell'] is not None and i<=92:
            a=rollout(i,reference)
            f=rollout(i,reference^1,True)
            r=rollout(i,reference^1)
            # One arm is factual. Match all subsequent decisions, results,
            # charges and feedback against the native path through the end.
            real=r if chosen['k']!=reference else a
            for j,e in enumerate(real,i):
                w=trace['windows'][j]
                assert json.loads(w['receipt'])['reserve']['first']==e['k']
                assert e['hit']==int(w['saved']['records'][0]['verdict']['goalAchieved'])
                assert e['labels']==w['result']['labels'] and e['charge']==w['result']['debit']['charge']
                v.check(w['result']['retained']['probabilities'],e['probabilities'])
            assert r[0]['labels']==f[0]['labels'] and a[0]['picked']!=r[0]['picked']
            if not r[0]['charge']:assert r==f
            def components(h):
                def tail(path):return sum(x['contrast'] for x in path[1:h])
                immediate=r[0]['contrast']
                feedback=tail(f)-tail(a)
                credit=tail(r)-tail(f)
                realized=sum(x['hit']-y['hit'] for x,y in zip(r[:h],a[:h]))
                total=immediate+feedback+credit
                assert total==sum(x['contrast']-y['contrast'] for x,y in zip(r[:h],a[:h]))
                return dict(immediate=immediate,feedback=feedback,credit=credit,total=total,realized=realized)
            short=components(4)
            end=components(len(r))
            if mode=='calibrated':
                assert short['feedback']==end['feedback']==short['credit']==end['credit']==0
            row=v.TABLE[chosen['cell']]
            rows.append(dict(key=case['key'],t=i,source=source,cell=chosen['cell'],remaining=model[2],
                debit=r[0]['charge'],forecast=chosen['gain'],fitMean=row['mean'],fitScore=row['calibrated'],
                short=short,end=end))
        model=nxt
    return rows


def summarize(rows):
    def summary(h):
        fields=['immediate','feedback','credit','total']
        out={k:rate*sum(e[h][k] for e in rows) for k in fields}
        out['realized']=sum(e[h]['realized'] for e in rows)
        out['creditChanges']=sum(e[h]['credit']!=0 for e in rows)
        out['feedbackChanges']=sum(e[h]['feedback']!=0 for e in rows)
        return out
    return dict(n=len(rows),forecast=fsum(e['forecast'] for e in rows),
        fittedImmediate=fsum(e['fitMean'][0] for e in rows),
        rawSE=fsum((e['forecast']-rate*e['short']['immediate'])**2 for e in rows),
        fittedSE=fsum((e['fitMean'][0]-rate*e['short']['immediate'])**2 for e in rows),
        predicted=fsum(e['fitScore'] for e in rows),debits=sum(e['debit'] for e in rows),
        balances=dict(Counter(str(e['remaining']) for e in rows)),
        reversed=sum(e['short']['total']*e['end']['total']<0 for e in rows),
        short=summary('short'),end=summary('end'))


def run():
    data,protocol=v.load()
    index={x['key']:x['source'] for x in protocol['cases']}
    result={'scope':'Exploratory overlapping historical forks with fixed external inputs. Counts are not policy values.'}
    for mode in ('calibrated','fixed'):
        rows=[]
        for case in data['cases']:
            with gzip.open(HERE/'traces'/(case['key']+'-'+mode+'.json.gz')) as f:t=json.load(f)
            assert t['key']==case['key'] and t['cfg']['mode']==mode
            rows.extend(inspect(case,mode,t,index[case['key']]))
        def group(k):return {str(j):summarize([e for e in rows if e[k]==j]) for j in sorted({e[k] for e in rows})}
        result[mode]=dict(summary=summarize(rows),sources=group('source'),bins=group('cell'),events=rows)
        print(mode,result[mode]['summary'],flush=True)
    return result


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    out=HERE/'forks.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        v.check(json.loads(out.read_bytes()),result)

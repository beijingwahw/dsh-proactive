"""Post hoc replay, never feeds publication gates or the behavior estimator."""
import hashlib,json,subprocess
from collections import Counter
from score_native import HERE,read,emit,base,start,sha,plan,learn,HI,LO
from joint_oracle import values

ARCHIVES=[155,156,158,159,160,162,163]
METHODS=[i+'-'+j for i in ('direct','paired') for j in ('freeze','direct','paired','skip')]

def step(actions,panel,i):
    hits,samples=[],[]
    for a,c in zip(actions,panel,strict=True):
        v=c['values'][i]
        first=a%2
        u=c['draws'][i][1]
        ref=first^int(u>=HI)
        role=first^int(u>=(LO if a>=2 and v[first]>1000 else HI))
        hits.append(v[role]<=1000)
        other=v[1-ref]<=1000 if a>=2 and first!=role else None
        samples.append(dict(role=ref,hit=v[ref]<=1000,disclosed=other))
    return hits,samples


def best(states,i,skip):
    # Factorize: pick the best direct role per stream, then compare the
    # improvement from paying for the best inspection on each single stream.
    laws=[base.forecast(base.cells,s['allocation']) for s in states]
    rewards=[values(q) for q in laws]
    first=[int(q[1]>q[2]+1e-12) for q in laws]
    if skip:return first
    lift=[max(v[2:])-max(v[:2]) for v in rewards]
    if max(lift)>1e-10:
        n=len(states)
        order=[(i-32+k)%n for k in range(n)]
        j=next(j for j in order if max(lift)-lift[j]<=1e-10)
        assert abs(rewards[j][2]-rewards[j][3])<1e-10
        first[j]+=2
    return first


def panel_result(row,panel,tape):
    states,spent,history=start(len(panel)),0,{}
    for i in range(48):
        p=plan(states,'minimax',i,[c['swaps'][i] if i<32 else 0 for c in panel],spent,tape[i])
        actions=[q['first']+2*int(j==p['selected']) for j,q in enumerate(p['quotes'])]
        hits,samples=step(actions,panel,i)
        assert row['history'][i]==samples
        states=learn(states,'minimax',i,samples,p,history)
        spent+=int(p['selected'] is not None)
    assert spent==16
    results={}
    assert list(row['methods'])==METHODS
    for m,dates in row['methods'].items():
        first,second=m.split('-')
        beliefs=[dict(x,allocation=x['allocation' if first=='paired' else 'direct']) for x in states]
        totals=Counter(hits=0,paid=0,last=0,base=0,extras=0)
        assert len(dates)==48
        for i,logged in enumerate(dates,48):
            a=best(beliefs,i,second=='skip')
            assert a==logged['actions']
            hits,samples=step(a,panel,i)
            assert hits==logged['hits']
            totals.update(hits=sum(hits),last=sum(hits)*int(i>=72),paid=int(max(a)>=2),
                base=sum(x['hit'] for x in samples),extras=sum(x['disclosed'] is not None for x in samples))
            if second!='freeze':
                if second!='paired':samples=[dict(s,disclosed=None) for s in samples]
                beliefs=base.advance(beliefs,'myopic',i,samples)
            assert logged['weights']==sha([x['allocation'] for x in beliefs])
        totals.update(tenths=105*totals['hits']-22*len(states)*48-4*totals['paid'])
        results[m]=dict(totals)
    return results


def main():
    rows=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'factorial.mjs')]))
    assert [(x['batch'],x['k']) for x in rows]==[(b,k) for b in ARCHIVES for k in range(4)]
    past=read('../phase3-batch162/frozenComparison')['groups']
    adaptive=read('../phase3-batch161/replay')['archives']
    allresults={}
    tasks=0
    for b in ARCHIVES:
        root=HERE.parent/f'phase3-batch{b}'
        cfg=json.loads((root/'protocol.json').read_bytes())
        data=json.loads((root/'inputs.json').read_bytes())
        assert data['protocol']==hashlib.sha256((root/'protocol.json').read_bytes()).hexdigest()
        assert json.loads((root/'prior.json').read_bytes())==base.prior
        tasks+=len(data['cases'])*48
        panels=[panel_result(row,data['cases'][row['k']::4],cfg['tapes'][row['k']]) for row in rows if row['batch']==b]
        totals={m:{key:sum(p[m][key] for p in panels) for key in panels[0][m]} for m in METHODS}
        if b!=163:
            previous=past[str(b)]['pooled']
            for m,name in [('direct-freeze','direct'),('paired-freeze','full')]:
                for field in ('hits','paid','base','last','tenths'):assert previous[name][field]==totals[m][field]
        native=adaptive[str(b)]['pooled'] if b<162 else json.loads((root/'native.json').read_bytes())['pooled']
        aligned={'paired-paired':'myopic'}
        if b==163:aligned.update({'direct-freeze':'direct','paired-freeze':'paired'})
        for m,name in aligned.items():
            for field in ('hits','base','last'):assert totals[m][field]==native[name][field]
            assert abs(totals[m]['tenths']/10-native[name]['logical'])<1e-8
        print(b,[t['hits'] for t in totals.values()])
        allresults[str(b)]=dict(panels=panels,pooled=totals)
    overall={m:{key:sum(v['pooled'][m][key] for v in allresults.values())
                    for key in totals[m]} for m in METHODS}
    print('tasks',tasks,[(m,x['hits'],x['tenths']/10) for m,x in overall.items()])
    emit('factorial',dict(posthoc=True,tasks=tasks,unit='tenths of logical credit',groups=allresults,overall=overall))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

"""Independent decision and cost accounting. Exact uniform upper benchmark."""
from oracle178 import HERE,ARCHIVE,answer,interval,table,read,sha,verify
from itertools import combinations
from math import comb,fsum
import json,sys

def uniform(pair,inputs,i):
    # Give uniform sampling free computation. This favors the comparator.
    v,queries=pair
    k=min(len(queries),4)
    full=(1<<len(v))-1
    if v[0]>0 or v[-1]<=0:k=0
    options=[mask if answer(inputs,i,q) else ~mask for q,mask in queries]
    passed=total=0
    for subset in combinations(options,k):
        bits=full
        for mask in subset:bits&=mask
        lo,hi=interval(v,bits)
        passed+=int(max(lo,-hi)>4*k)
        total+=1
    assert total==comb(len(queries),k)
    return dict(reads=k,passed=passed,total=total,probability=passed/total)

def main():
    original=read(ARCHIVE/'protocol.json')
    raw=read(ARCHIVE/'inputs.json')
    design=read(HERE/'design.json')
    cases=raw['cases']
    inputs=dict(raw,dates=[s['dates'] for s in original['sources']])
    cfg=dict(sources=[dict(hash=sha(s)) for s in original['sources']])
    data=read(HERE/'transfer.json')
    assert inputs['eligible']==list(range(9)) and len(data['bounds'])==9 and len(data['paths'])==40
    for i,b in enumerate(data['bounds']):assert b['source']==i and b['logger']=='never'
    tables=[table(i,r,inputs,cfg) for i,r in enumerate(data['bounds'])]
    for r,(_,queries) in zip(data['bounds'],tables,strict=True):
        assert r['queries']==[q for q,_ in queries]
    decisions=[]
    for j,record in enumerate(data['paths']):
        i,rem=divmod(j,4)
        path=record['path']
        policy=design['policies'][(i+rem)%4]
        assert i==record['index'] and policy==path['policy']
        scope=inputs if i==9 else dict(inputs,cases=cases[4*i:4*i+4])
        evidence=tables if i==9 else tables[i:i+1]
        result=verify(evidence,scope,path)
        lo,hi=result['interval']
        fee=result['fee']
        cpu=(record['meter']['user']+record['meter']['system'])/1000
        wall=record['meter']['wall']
        assert min(record['meter'].values())>=0
        total=fee+.001*cpu+.0001*wall
        budget=cpu<=3000 and wall<=6000 and total<=5.2
        margin=max(lo,-hi) if lo>0 or hi<0 else 0
        decisions.append(dict(index=i,policy=policy,interval=[lo,hi],verdict=result['verdict'],
            reads=result['reads'],cost=total,budget=budget,guaranteed=margin-total,
            passed=budget and margin>total))
    # Withheld comparison released only after all choices and intervals.
    groups=read(ARCHIVE/'result.json')['groups']
    for d in decisions:
        value=round(fsum(g['metrics']['support']['logical']-g['metrics']['never']['logical']
                    for g in groups if d['index']==9 or g['source']==d['index']),5)
        lo,hi=d['interval']
        assert lo<=value<=hi
        if d['verdict']=='support':assert value>0
        if d['verdict']=='logger':assert value<=0
        # Loss of selecting the identified policy relative to hindsight.
        # No decision is issued for ambiguous cases.
        d.update(actual=value,selectionLoss=None if d['verdict']=='unidentified' else 0)
    random=[uniform(pair,inputs,i) for i,pair in enumerate(tables)]
    summary={}
    for policy in design['policies']:
        rows=[r for r in decisions if r['index']<9 and r['policy']==policy]
        assert len(rows)==9
        summary[policy]=dict(passed=sum(r['passed'] for r in rows),reads=sum(r['reads'] for r in rows),
            activePassed=sum(r['passed'] and r['reads']>0 for r in rows),
            unresolved=sum(r['verdict']=='unidentified' for r in rows),cost=fsum(r['cost'] for r in rows))
    expected=fsum(x['probability'] for x in random)
    report=dict(postHoc=True,summary=summary,uniform=random,uniformExpected=expected,
        primaryPassed=summary['width']['passed']>max(expected,summary['oldest']['passed'],summary['latest']['passed']),
        deployment=False,decisions=decisions,assignments=sum(len(t[0]) for t in tables))
    print(summary,expected,report['primaryPassed'],report['assignments'])
    path=HERE/'result.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and read(path)==report

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

"""Exploratory transport check. Earlier panels are known development data.
Do not pool repeats as independent samples or modify any gate."""
from grade_value import HERE,read,emit,check,sha,base,plan,learn,start,HI,LO,GRID,MODES,review,UTILITY
from math import fsum
import hashlib,json,subprocess

BATCHES=[155,156,158,159,160,162,163,164,165]


def score(cases,decision):
    hits=last=0
    value=[]
    for j,c in enumerate(cases):
        first=decision['first'][j]
        paid=j==decision['choice']
        for i in range(64,96):
            v=[x<=1000 for x in c['values'][i]]
            draw=c['draws'][i][1]
            action=first^int(draw>=(LO if paid and not v[first] else HI))
            hits+=v[action]
            if i>=80:last+=v[action]
            value.append(UTILITY[first+2*paid][2*int(v[0])+int(v[1])])
    return hits,last,fsum(value)


def simulate(row,inputs,cfg):
    k=row['k']
    cases=inputs['cases'][k::4]
    keys=[x['key'] for x in cases]
    tape=cfg['tapes'][k]
    states=start(len(cases))
    history={'items':[]}
    spent=0
    decision=None
    for i,step in enumerate(row['path']):
        if i==64:
            def lookup(q):
                return cases[q['stream']]['values'][q['index']][1-q['role']]<=1000
            reviews={m:review(m,states,history['items'],tape[i],lookup) for m in MODES[:5]}
            spec,proof,states=reviews['lookahead']
            check(row['audit'],dict(spec=spec,proof=proof))
            decision=proof['decision']
            spent+=len(proof['steps'])
        p=plan(states,'lookahead',i,[x['swaps'][i] if i<32 else 0 for x in cases],spent,tape[i],decision)
        first=[q['first'] for q in p['quotes']]
        assert step['first']==first and step['selected']==p['selected'] and step['alternatives']==p['alternatives']
        samples=[]
        facts=[]
        for j,c in enumerate(cases):
            v=[x<=1000 for x in c['values'][i]]
            a=first[j]
            draw=c['draws'][i][1]
            paid=p['selected']==j
            reference=a^int(draw>=HI)
            chosen=a^int(draw>=(LO if paid and not v[a] else HI))
            facts.append(dict(hit=v[chosen],chosen=chosen,draw=draw))
            samples.append(dict(role=reference,hit=v[reference],
                disclosed=v[1-reference] if paid and chosen!=a else None))
        states=learn(states,'lookahead',i,samples,p,history,facts,inputs['protocol'],keys)
        spent+=int(p['selected'] is not None)
        check(step['state'],dict(cursor=i+1,reads=spent,samples=samples,weights=sha([x['allocation'] for x in states]),
                       directWeights=sha([x['direct'] for x in states])))
    assert len(row['path'])==96
    ref=reviews['none'][1]['decision']
    baseline,late,avg=score(cases,ref)
    outcomes={}
    for m,(_,proof,_) in reviews.items():
        choice=proof['decision']
        steps=proof['steps']
        reads=len(steps)
        hit,last,value=score(cases,choice)
        root=steps[0]['before'] if steps else proof['stop']
        loss=0.
        for step in steps:
            q=step['before']['next']
            prediction=next(x['p'] for x in step['before']['choices'] if x['question']==q)
            loss+=(prediction-int(step['answer']['qualifies']))**2
        stats=dict(reads=reads,changed=int(choice!=ref),order=int(choice['first']!=ref['first']),
            allocation=int(choice['choice']!=ref['choice']),hits=hit-baseline,late=last-late,
            logical=10.5*(hit-baseline)-.4*reads,integrated=value-avg-.4*reads,answerSquaredError=loss)
        if m=='lookahead':
            stats['expected']=max([0.]+[x['gain'] for x in root['choices']])
            stats['beyondGreedy']=int(reads>0 and not reviews['greedy'][1]['steps'])
        outcomes[m]=stats
        if row['batch']==165:
            scores=read('native')['panels'][k]
            assert scores[m]['hits']==hit and scores[m]['last']==last and scores[m]['audits']==reads
            for name in ('logical','integrated'):
                assert abs(scores[m][name]-scores['none'][name]-stats[name])<1e-7
    return outcomes


def pool(panels):
    return {m:{key:round(fsum(row[m][key] for row in panels),8) for key in panels[0][m]} for m in MODES[:5]}


def main():
    rows=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'temporal.mjs')]))
    assert [(x['batch'],x['k']) for x in rows]==[(b,k) for b in BATCHES for k in range(4)]
    reports={}
    allpanels=[]
    for b in BATCHES:
        folder=HERE.parent/f'phase3-batch{b}'
        data=json.loads((folder/'inputs.json').read_bytes())
        cfg=json.loads((folder/'protocol.json').read_bytes())
        assert hashlib.sha256((folder/'protocol.json').read_bytes()).hexdigest()==data['protocol']
        assert json.loads((folder/'prior.json').read_bytes())==base.prior
        panels=[simulate(row,data,cfg) for row in rows if row['batch']==b]
        pooled=pool(panels)
        reports[str(b)]=dict(panels=panels,pooled=pooled)
        allpanels.extend(panels)
        print(b,pooled['lookahead'])
    print('Development only',pool(allpanels[:-4])['lookahead'])
    emit('temporal',dict(exploratory=True,groups=reports,previous=pool(allpanels[:-4])))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

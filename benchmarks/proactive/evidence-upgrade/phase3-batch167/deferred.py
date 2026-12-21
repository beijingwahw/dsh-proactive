"""Post-hoc stopping-time replay. Check via late conditioning, independently
of the two virtual copies and early replay used in TypeScript."""
import subprocess
from grade_factorial import read,emit
from factorial_oracle import *
from development import BATCHES

def prepare(cases,protocol,tape):
    states=start(len(cases))
    history={'items':[]}
    streams=[x['key'] for x in cases]
    spent=0
    for i in range(64):
        orders=[c['swaps'][i] if i<32 else 0 for c in cases]
        p=plan(states,'none',i,orders,spent,tape[i],None,None)
        samples=[]
        facts=[]
        for j,c in enumerate(cases):
            z=[v<=1000 for v in c['values'][i]]
            d=c['draws'][i][1]
            f=p['quotes'][j]['first']
            a,hit,probe=observation(z,d,f,j==p['selected'])
            role,ref,_=observation(z,d,f,False)
            samples.append(dict(role=role,hit=ref,disclosed=z[1-role] if probe is not None and a!=f else None))
            facts.append(dict(chosen=a,hit=hit,inspected=probe,draw=d))
        states,_=update(states,'none',i,samples,p,history,facts,protocol,streams,None)
        spent+=int(p['selected'] is not None)
    def forbidden(q):raise AssertionError(q)
    _,proof,states=review('none',states,history['items'],tape[64],forbidden)
    return proof['decision'],states,protocol,streams

def verify(cases,seed,row,reference):
    policy=Matched(row['use'],*seed)
    first=paid=None
    goals=relative=0
    states=seed[1]
    assert len(row['path'])==32
    for i,event in enumerate(row['path'],64):
        req=policy.offer()
        assert req['stop']==event['stop'] and event['index']==i
        item=req['choices'][0] if req['choices'] else None
        take=False
        if item:
            if first is None:first=i
            q=item['question']
            check(event['day'],dict(q=q['index'],p=item['p'],fail=item['fail']['choice'],
                                    **{'pass':item['pass']['choice']}))
            take=any(item[name]['choice']!=event['stop'] for name in ('pass','fail'))
            if take:
                assert paid is None
                paid=i
                bit=cases[q['stream']]['values'][q['index']][1-q['role']]<=1000
                witness=dict(qualifies=bit,operation=q['operation'],revision=q['revision'])
                assert witness==event['w']
                policy.accept(q,witness)
        else:assert event['day'] is None
        assert (event['w'] is not None)==take
        assert event['probabilities']==([int(not take),int(take)] if item else [1])
        _,_,choice=policy.assignment()
        assert choice==event['selected']
        facts=[]
        samples=[]
        for j,c in enumerate(cases):
            z=[v<=1000 for v in c['values'][i]]
            d=c['draws'][i][1]
            f=policy.first[j]
            a,hit,probe=observation(z,d,f,j==choice)
            role,ref,_=observation(z,d,f,False)
            samples.append(dict(role=role,hit=ref,disclosed=None))
            facts.append(dict(chosen=a,hit=hit,inspected=probe,draw=d))
            goals+=hit
            relative+=hit-observation(z,d,f,j==policy.b)[1]
        assert event['goals']==[f['hit'] for f in facts]
        if reference is not None:
            original=reference[i-64]
            assert choice==original['selected'] and event['goals']==original['hits']
        states,_=policy.settle(states,samples,choice,facts)
        assert -LIMIT<=policy.floor==event['lower']<=105*relative-4*policy.used
    return dict(first=first,paid=paid,goals=goals,relative=relative,feeSaved=.4*int(first is not None and paid is None))

def main():
    uses=['reconcile','learn','both']
    original=read('native')
    previous=read('development')
    rows=[]
    with subprocess.Popen(['node','--import','tsx',str(HERE/'deferred.mjs')],stdout=subprocess.PIPE) as p:
        for b in BATCHES+[167]:
            data,cfg=[read('../phase3-batch'+str(b)+'/'+x) for x in ('inputs','protocol')]
            for k in range(4):
                cases=data['cases'][k::4]
                seed=prepare(cases,data['protocol'],cfg['tapes'][k])
                for use in uses:
                    record=json.loads(p.stdout.readline())
                    assert (record['batch'],record['k'],record['use'])==(b,k,use)
                    ref=original['decisions'][k][use] if b==167 else None
                    outcome=verify(cases,seed,record,ref)
                    expected=original['panels'][k][use] if b==167 else previous['panels'][str(b)][k][use]
                    assert int(outcome['first'] is not None)==expected['audits']
                    assert outcome['goals' if b==167 else 'relative']==expected['hits']
                    rows.append(dict(batch=b,k=k,use=use,**outcome))
        assert not p.stdout.read() and p.wait()==0
    group={}
    for label in ['development','B167']:
        group[label]={}
        for use in uses:
            subset=[x for x in rows if x['use']==use and (x['batch']==167)==(label=='B167')]
            group[label][use]=dict(early=sum(x['first'] is not None for x in subset),
                delayed=sum(x['paid'] is not None for x in subset),
                sameDay=sum(x['paid'] is not None and x['paid']==x['first'] for x in subset),
                saved=round(fsum(x['feeSaved'] for x in subset),6),goals=sum(x['goals'] for x in subset))
    print(group)
    emit('deferred',dict(postHoc=True,simulation=True,deploy=False,rows=rows,group=group))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

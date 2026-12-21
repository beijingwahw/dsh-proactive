"""Independent audit design and later-policy scoring, in event time."""
from concurrent.futures import ProcessPoolExecutor
from math import fsum,isfinite
from native179 import (HERE,BASE,read,trace,prefix,score,check,sha,DESIGN,PRIOR,materialize)
from decision179 import build,score_audit
import sys,json

SPEC=read(HERE/'design.json')
POLICIES=SPEC['policies']
NATIVE=SPEC['nativeModes']
CAP=SPEC['caps']
METRICS=('net','logical','integrated')

def audit_cost(m):
    assert set(m)=={'user','system','wall'}
    assert all(type(v) in (int,float) and v>=0 and isfinite(v) for v in m.values())
    return (m['user']+m['system'])/1000,m['wall']

def evaluate(i):
    inputs=read(HERE/'inputs.json')
    cases=inputs['cases'][4*i:4*i+4]
    ids=set()
    pre=[prefix(i,k,inputs,ids) for k in range(4)]
    logs=[trace(f'native/{i}-{k}-never.json.gz') for k in range(4)]
    base=[score(logs[k],i,k,'never',cases[k],pre[k],ids)[0] for k in range(4)]
    batch=read(HERE/f'audits/{i}.json')
    assert batch['protocol']==inputs['protocol'] and batch['i']==i and len(batch['results'])==len(POLICIES)
    assert batch['head']==sha([inputs['protocol'],i,batch['results']])
    root=batch['results'][0]['result']['root']
    ctx=build(i,inputs,pre,logs,root)
    audits={}
    for j,row in enumerate(batch['results']):
        m=row['mode']
        assert m==POLICIES[(i+j)%len(POLICIES)] and row['result']['root']==root
        result=score_audit(ctx,m,row['result'],logs[0])
        cpu,wall=audit_cost(row['meter'])
        charge=cpu*.001+wall*.0001
        bill=.4*result['reads']+charge
        within=cpu<=CAP['auditCpuMs'] and wall<=CAP['auditWallMs'] and bill<=CAP['auditCredits']
        margin=max(0,result['lo'],-result['hi'])
        audits[m]=dict(**result,cpu=cpu,wall=wall,charge=charge,cost=bill,margin=margin,
            passed=within and margin>bill,budget=within)
    # All policy choices have been reconstructed. Now open the target
    # comparison and later tasks. Neither can inform the questions.
    reference=[]
    outcomes={m:[] for m in NATIVE}
    for k,case in enumerate(cases):
        target=trace(f'native/{i}-{k}-support.json.gz')
        reference.append(score(target,i,k,'support',case,pre[k],ids)[0])
        anchor=sha([logs[k]['saved']['head'],batch['head']])
        tail=[dict(state=dict(samples=[d['w']['sample']])) for d in logs[k]['days']]
        tail[-1]['status']=dict(head=anchor)
        history=pre[k][32:]+tail
        later=dict(case,values=case['values'][32:],draws=case['draws'][32:])
        assert len(history)==64 and len(later['values'])==80
        for m in NATIVE:
            log=trace(f'future/{i}-{k}-{m}.json.gz')
            metrics,raw=score(log,i,k,m,later,history,ids,True)
            assert len(raw)==16 and metrics['reads']<=8
            cpu=base[k]['cpuMs']+metrics['cpuMs']
            wall=base[k]['wallMs']+metrics['wallMs']
            work=base[k]['work']+metrics['work']+cpu*.001+wall*.0001
            assert cpu<=CAP['panelCpuMs'] and wall<=CAP['panelWallMs'] and work<=CAP['panelCredits']
            assert base[k]['reads']==0 and 16+metrics['reads']<=CAP['panelReads']
            outcomes[m].append(dict(metrics=metrics,work=work,cpu=cpu,wall=wall))
    difference=round(fsum(x['logical']-y['logical'] for x,y in zip(reference,base,strict=True)),7)
    for r in audits.values():
        assert r['lo']<=difference<=r['hi']
        if r['sign']=='support':assert difference>0
        if r['sign']=='never':assert difference<0
        if r['sign']=='tie':assert difference==0
    shared=fsum(x['logical']-x['net'] for x in base)
    transfer={}
    for m in NATIVE+POLICIES:
        audit=audits.get(m)
        selected=audit['choice'] if audit else m
        rows=outcomes[selected]
        totals={f:fsum(x['metrics'][f] for x in rows) for f in
                ('logical','integrated','net','late','hits','reads','brier','priceBrier')}
        totals['net']-=shared
        if audit:
            totals['net']-=audit['cost']
            for f in ('logical','integrated'):totals[f]-=.4*audit['reads']
        transfer[m]=dict(**totals,choice=selected)
    print('Verified source',i,'completions',len(ctx[0]),flush=True)
    return dict(index=i,source=inputs['eligible'][i],difference=difference,completions=len(ctx[0]),
                historical=dict(support=reference,never=base),audits=audits,later=outcomes,transfer=transfer)

def summarize(rows):
    n=len(rows)
    all_ok=all(x['budget'] for g in rows for x in g['audits'].values())
    audits={}
    for m in POLICIES:
        v=[r['audits'][m] for r in rows]
        reads=sum(x['reads'] for x in v)
        audits[m]=dict(passed=sum(x['passed'] for x in v),
            fromQueries=sum(x['passed'] and x['reads']>0 for x in v),reads=reads,
            support=sum(x['choice']=='support' for x in v),
            unknown=sum(x['sign']=='unidentified' for x in v),fee=fsum(x['cost'] for x in v),
            conditionalBrier=fsum(x['brierSum'] for x in v)/reads if reads else None)
    totals={}
    for m in NATIVE+POLICIES:
        totals[m]={f:fsum(r['transfer'][m][f] for r in rows)
                   for f in rows[0]['transfer'][m] if f!='choice'}
        for f in ('brier','priceBrier'):totals[m][f]/=n*64
    diffs={}
    for m in totals:
        if m=='tree':continue
        changes=[r['transfer']['tree']['net']-r['transfer'][m]['net'] for r in rows]
        delta={f:round(totals['tree'][f]-totals[m][f],8) for f in METRICS}
        wins=sum(x>1e-9 for x in changes)
        losses=sum(x< -1e-9 for x in changes)
        diffs[m]=dict(**delta,wins=wins,losses=losses,passed=wins>losses and min(delta.values())>0)
    ready=n>=3 and all_ok
    audit_pass=ready and audits['tree']['passed']>max(audits[m]['passed'] for m in ('width','one'))
    transfer_pass=ready and all(diffs[m]['passed'] for m in ('width','one','zero','support','never'))
    learning=transfer_pass and all(diffs[m]['passed'] for m in ('flat','frozen','shuffle','reset','static'))
    return dict(auditPassed=audit_pass,transferPassed=transfer_pass,learningPassed=learning,budgets=all_ok,
        deployment=False,ope='unidentified across deterministic audit choices',
        sources=n,assignments=sum(r['completions'] for r in rows),audit=audits,totals=totals,deltas=diffs,rows=rows)

def main():
    inputs=materialize()
    assert inputs==read(HERE/'inputs.json') and PRIOR==read(BASE/'phase3-batch172/prior.json')
    n=len(inputs['eligible'])
    assert n>0
    for folder,modes in [('traces',['random']),('native',DESIGN['modes']),('future',NATIVE)]:
        assert {p.name for p in (HERE/folder).glob('*.gz')}=={
            f'{i}-{k}-{m}.json.gz' for i in range(n) for k in range(4) for m in modes}
    assert {p.name for p in (HERE/'audits').iterdir()}=={f'{i}.json' for i in range(n)}
    with ProcessPoolExecutor(3) as workers:report=summarize(list(workers.map(evaluate,range(n))))
    print('Passed',*[report[m] for m in ('budgets','auditPassed','transferPassed','learningPassed')])
    for m,v in report['totals'].items():
        print(m,report['audit'].get(m,{}).get('passed'),*[round(v[f],4) for f in METRICS])
    path=HERE/'result.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(path),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

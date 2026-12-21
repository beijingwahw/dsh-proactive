"""Score all trajectories and both preregistered enrollment strata from independent evidence."""
import argparse
import copy
import json
from pathlib import Path

from score import here, horizon, parse, path_score, price, protocol, sha, skip, unpack, verify, windows


def grade(provider, run):
    assert run['provider']==provider and run['binding']==sha((here/'binding.json').read_bytes())
    calendar=windows(provider)
    registered=protocol['arms']
    assert set(run['policies'])==set(registered)
    seen=set(),set()
    policies={}
    traces={}
    training=None
    for arm in registered:
        _,prefix,trace,m=path_score(provider,calendar,run['policies'][arm],0,len(calendar),arm,([],None),seen,retain=arm=='range')
        if arm=='range':seeds=prefix
        train=[(r['index'],r['name'],r['status']) for r in trace if not calendar[r['index']]['evaluation']]
        if training is None:training=train
        else:assert training==train
        policies[arm]=m
        traces[arm]=trace
    def changes(a,b):
        assert [r['index'] for r in a]==[r['index'] for r in b]
        return [dict(index=x['index'],left=x['name'],right=y['name'],delta=x['net']-y['net']) for x,y in zip(a,b)
                if x['name']!=y['name']]
    forks=iter(run['forks'])
    cursor=dict(audit=0,endorsed=0)
    offers=[]
    events=[]
    for row in traces['range']:
        i=row['index']
        w=calendar[i]
        if not w['evaluation']:continue
        paid,anchor,stats=seeds[i]
        terms=stats['lookahead']
        if not terms:continue
        target=terms['name']
        assert row['name']==skip and len(w['candidates'])==1 and terms['p']<price
        durable=len(calendar)-i-1>=horizon
        endorsed=terms['advantage']>1e-12
        short={k:v for k,v in terms.items() if k!='pairs'}
        offers.append(dict(index=i,at=w['at'],consumer=target,completeHorizon=durable,forecast=short))
        if not durable:continue
        strata=[key for key,after in cursor.items() if i>=after and (key=='audit' or endorsed)]
        if not strata:continue
        f=next(forks)
        assert (f['index'],f['target'],f['rootDecision'],f['strata'])==(i,target,row['id'],strata)
        end=i+1+horizon
        for key in strata:cursor[key]=end
        def leg(key,lo,hi,seed,forced=None):
            state,_,trace,metrics=path_score(provider,calendar,f[key],lo,hi,'range',seed,seen,forced=forced)
            assert metrics['budgetPass']
            return state,trace,metrics['evaluation']
        base=(paid,anchor)
        observed,read,immediate=leg('common',i,i+1,base,('audit-read',target))
        no_purchase,_,idle=leg('noPurchase',i,i+1,base,('audit-skip',skip))
        assert immediate['reads']==1 and idle['net']==idle['reads']==0
        rid=read[0]['id']
        assert f['sharedReceipt']==rid and observed[0][-1]['id']==rid
        blind=copy.deepcopy(observed)
        hidden=blind[0][-1]
        del hidden['hit'],hidden['declaration']
        hidden['visible']=False
        _,v,vm=leg('visible',i+1,end,observed)
        _,m,mm=leg('masked',i+1,end,blind)
        _,s,sm=leg('skipped',i+1,end,no_purchase)
        assert f['visible']['seedAnchor']==f['masked']['seedAnchor']==f['common']['anchor']
        assert [(r['name'],r['status'],r['predictions'],r['net']) for r in m]==[(r['name'],r['status'],r['predictions'],r['net']) for r in s]
        diffs=changes(v,m)
        delta=vm['net']-mm['net']
        whole=immediate['net']+vm['net']-sm['net']
        assert sum(r['delta'] for r in diffs)==delta and whole==immediate['net']+delta
        events.append(dict(index=i,at=w['at'],consumer=target,strata=strata,sharedReceipt=rid,
            forecast=short,triggerStatus=read[0]['status'],immediateNet=immediate['net'],futureVisible=vm['net'],
            futureMasked=mm['net'],futureSkipped=sm['net'],futureContent=delta,totalNet=whole,
            futureDecisions=len(v),changedActions=diffs,changedPredictions=sum(x['predictions']!=y['predictions'] for x,y in zip(v,m,strict=True)),
            actualSingletonVisits=sum([c['name'] for c in w2['candidates']]==[target] for w2 in calendar[i+1:end]),
            resourceMs={k:[f[k]['actorCpuMs'],f[k]['hostCpuMs'],f[k]['hostWallMs']] for k in ('common','noPurchase','visible','masked','skipped')}))
    assert next(forks,None) is None
    strata={}
    for key in cursor:
        e=[x for x in events if key in x['strata']]
        actions=sum(len(x['changedActions']) for x in e)
        future=sum(x['futureContent'] for x in e)
        net=sum(x['totalNet'] for x in e)
        strata[key]=dict(count=len(e),cost=price*len(e),immediate=sum(x['immediateNet'] for x in e),
                         future=future,net=net,changedActions=actions,positiveTests=sum(x['totalNet']>0 for x in e),
                         eligibleSupport=len(e)>=3,passes=len(e)>=3 and future>0 and net>0 and actions>0)
    nets={a:v['evaluation']['net'] for a,v in policies.items()}
    budgets=all(v['budgetPass'] for v in policies.values())
    return dict(eligible=offers,events=events,strata=strata,policies=policies,net=nets,
                decisions=len(seen[0]),paidAttempts=len(seen[1]),activeVsRange=changes(traces['active'],traces['range']),
                budgetPass=budgets,promotion=budgets and strata['endorsed']['passes'] and
                all(nets['active']>v for a,v in nets.items() if a!='active'))


def study(directory):
    verify()
    for path,digest in json.loads((here/'binding.json').read_bytes()).items():assert sha((here/path).read_bytes())==digest,path
    assert {p.name for p in directory.glob('*.json.gz')}=={p+'.json.gz' for p in protocol['streams']}
    return {p:grade(p,unpack(directory/(p+'.json.gz'))) for p in protocol['streams']}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('runs',type=Path);parser.add_argument('out',type=Path)
    args=parser.parse_args();result=study(args.runs)
    if args.out.exists():assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
    for p,v in result.items():print(p,len(v['eligible']),v['strata'],v['net'])

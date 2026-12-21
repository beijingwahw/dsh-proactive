"""B144 historical replay. Validate both arms, including the final action artifact."""
import gzip, json, sys
from verify import HERE, check, config, load, score, summary

def grade():
    data,spec=load()
    ids=set()
    arms={'calibrated-risk':'traces-calibrated','noRead':'traces'}
    rows=[]
    materialized=[]
    for c in data['cases']:
        results={}
        for mode,folder in arms.items():
            name=c['key']+'-'+mode+'.json.gz'
            with gzip.open(HERE/folder/name) as f:t=json.load(f)
            cfg=config(c,mode,t['cfg']['series'])
            a=score(mode,c,cfg,t,ids)
            assert all(a['train'][k]+a['eval'][k]<=cap for k,cap in spec['cap'].items())
            results[mode]=a
            if mode=='noRead':continue
            mixed=wrong=exploration=directed=low=0
            for i,w in enumerate(t['windows'][32:],32):
                r=w['saved']['records'][0]
                action=json.loads(w['artifacts'][r['operationId']+'.json'])
                assert action['decisionId']==r['decision']['id']
                truth=r['verdict']['accepted']
                assert truth[action['scope']]==a['path'][i][3]
                # Diagnostic of the superseded directory-order scorer only.
                first=json.loads(next(iter(w['artifacts'].values())))
                mixed+=first['version']=='file-inspection.v1'
                wrong+=truth[first['scope']]!=truth[action['scope']]
                if i%16==0:
                    q=json.loads(w['receipt'])['acquisition']
                    low+=q['gate']=='below-margin-explore'
                    directed+=q['contrast']['certified']
                    exploration+=q['read'] and not q['contrast']['certified']
            materialized.append(dict(key=c['key'],inspectionFirst=mixed,wrongOutcomes=wrong,
                directed=directed,belowMargin=low,explorationReads=exploration))
        assert results['calibrated-risk']['path'][:32]==results['noRead']['path'][:32]
        rows.append(dict(scores=results))
    assert {p.name for p in (HERE/'traces-calibrated').iterdir()}=={
        c['key']+'-calibrated-risk.json.gz' for c in data['cases']}
    totals=summary(rows,arms)
    a,b=totals.values()
    diff={k:a[k]-b[k] for k in ('hits','unpaidGoals','net','logicalNet','reads')}
    assert abs(diff['logicalNet']-10.5*diff['hits']+.4*diff['reads'])<1e-8
    counts={k:sum(m[k] for m in materialized) for k in materialized[0] if k!='key'}
    return dict(cases=len(rows),totals=totals,difference=diff,audit=counts,rows=materialized,promotion=False)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=grade()
    print(result['difference'],result['audit'])
    file=HERE/'calibrated-risk.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',newline='\n') as f:json.dump(result,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[1:]
        check(json.loads(file.read_bytes()),result)

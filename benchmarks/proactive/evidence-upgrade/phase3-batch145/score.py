"""Score both training and evaluation from receipts, host files and native operations."""
import gzip,json,sys
from concurrent.futures import ProcessPoolExecutor
from load import load
from policy import HERE,config,policy,native

def grade_case(case,spec,inputs_hash):
    scores={}
    ids=set()
    for mode in spec['arms']:
        path=HERE/'traces'/f"{case['key']}-{mode}.json.gz"
        with gzip.open(path) as f:t=json.load(f)
        cfg=config(case,mode,t['cfg']['series'])
        try:
            s=native.score(mode,case,cfg,t,ids,protocol=native.sha((HERE/'protocol.json').read_bytes()),
                inputs_hash=inputs_hash,policy=policy)
        except Exception:
            print('failed',path.name,flush=True)
            raise
        for k,cap in spec['cap'].items():assert s['train'][k]+s['eval'][k]<=cap,(k,path)
        assert s['train']['reads']==8 and s['eval']['reads']<=16
        if mode!='static':assert s['path'][:32]==scores.get('full',s)['path'][:32]
        scores[mode]=s
    meta=next(c for c in spec['cases'] if c['key']==case['key'])
    return dict(key=case['key'],source=meta['source'],order=meta['order'],repeat=meta['repeat'],scores=scores),ids

def grade():
    data,spec,digest=load()
    cases=data['cases']
    arms=spec['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={f"{c['key']}-{k}.json.gz" for c in cases for k in arms}
    rows=[]
    seen=set()
    with ProcessPoolExecutor(5) as pool:
        for row,ids in pool.map(grade_case,cases,[spec]*len(cases),[digest]*len(cases)):
            assert seen.isdisjoint(ids)
            seen.update(ids)
            rows.append(row)
            print('verified',row['key'],flush=True)
    pooled=native.summary(rows,arms)
    sources={str(i):native.summary([r for r in rows if r['source']==i],arms) for i in data['eligible']}
    deleted={str(i):native.summary([r for r in rows if r['source']!=i],arms) for i in data['eligible'] if len(sources)>1}
    def compare(group,k):
        return {m:group['full'][m]-group[k][m] for m in ['hits','unpaidGoals','conditional','reads','logicalNet','net']}
    targets=['pooled','risk','frozen','masked','noRead']
    wins={k:{m:sum(compare(s,k)[m]>1e-9 for s in sources.values()) for m in ['unpaidGoals','logicalNet']} for k in targets}
    strict=all(compare(pooled,k)[m]>1e-9 for k in arms[1:] for m in ['unpaidGoals','conditional','logicalNet','net'])
    robust=all(wins[k][m]*2>len(sources) and all(compare(s,k)[m]>1e-9 for s in deleted.values())
        for k in targets for m in wins[k])
    print([(k,v['hits'],v['unpaidGoals'],v['reads'],round(v['logicalNet'],1)) for k,v in pooled.items()])
    return dict(protocol=data['protocol'],inputs=digest,pooled=pooled,sources=sources,leaveOneOut=deleted,
        wins=wins,strict=strict,robust=robust,enough=len(sources)>=4,promotion=False,paths=rows)

if __name__=='__main__':
    result=json.loads(json.dumps(grade(),allow_nan=False))
    file=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        native.check(json.loads(file.read_bytes()),result)

"""Exploratory decomposition. Synthetic policy combinations are never used
as observed arm scores. Condition on each actual 32-step training history."""
import gzip,json,sys
from math import fsum
from verify import HERE,load,L,H,LO,HI,check


def assess(c,logs):
    y=[[int(0<=v<=1000) for v in row] for row in c['values']]
    frozen=logs['scores']['frozen']['path']
    first=frozen[32][0]
    assert all(p[0]==first for p in frozen[32:])
    schedule=[p[1] for p in frozen]
    result={}
    for name in ['masked','passive','independent','naive','frozen']:
        with gzip.open(HERE/'traces'/(c['key']+'-'+name+'.json.gz')) as f:
            guard=json.load(f)
        # Reconstruct a frozen forecast from the last training checkpoint.
        # The first eval forecast must be the direct pre-observation forecast.
        from verify import states,plan
        s=guard['checkpoints'][0]
        base=json.loads(guard['windows'][32]['receipt'])
        worlds=states(name=='independent')
        schedule_candidate=[]
        for i in range(32,96):
            if i%4==0:spent=0
            a=plan('frozen',guard['cfg'],i,worlds,s['weights'],s['offers'],spent,None)
            schedule_candidate.append(int(a['enable']))
            spent+=int(a['enable'])
        assert a['ordered']==base['ordered']
        check(a['joint'],base['joint'])
        result[name]=dict(preferred=int(a['ordered'][0][-1]),schedule=schedule_candidate)
    result['static']=dict(preferred=0,schedule=[int(i%4==0) for i in range(64)])
    assert result['frozen']==dict(preferred=first,schedule=schedule[32:])

    def replay(pref,reads,measured=None):
        hits=0
        expected=0.
        for i,paid in enumerate(reads,32):
            u=pref
            good=y[i][u]
            cut=LO if paid and not good else HI
            j=int(c['draws'][i][1]>=cut)^u
            hits+=y[i][j]
            expected+=good*(cut/(2**48))+y[i][1-u]*(1-cut/(2**48))
            if measured is not None:
                assert measured[i][:4]==[pref,int(paid),j,y[i][j]]
        return dict(hits=hits,expected=expected,reads=sum(reads),logicalNet=10.5*hits-2.2*64-.4*sum(reads))
    outcomes={}
    for k,d in result.items():
        outcomes[k]=replay(d['preferred'],d['schedule'],logs['scores'][k]['path'] if k in ('frozen','static') else None)
        outcomes[k+'First']=replay(d['preferred'],result['static']['schedule'])
        outcomes[k+'NoRead']=replay(d['preferred'],[0]*64)
    outcomes['fixedRoleLearnedTime']=replay(0,schedule[32:])
    return dict(key=c['key'],source=logs['source'],order=logs['order'],programs=result,outcomes=outcomes)


def run():
    inputs,_=load()
    logs=json.loads((HERE/'scores.json').read_bytes())
    rows=[assess(c,r) for c,r in zip(inputs['cases'],logs['paths'],strict=True)]
    def combine(rows):
        return {k:{v:round(fsum(r['outcomes'][k][v] for r in rows),8) for v in ['hits','expected','reads','logicalNet']}
            for k in rows[0]['outcomes']}
    result=combine(rows)
    for k,r in result.items():print(k,r)
    assert all(result[k]['hits']==logs['primary']['arms'][k]['hits'] for k in ('frozen','static'))
    return dict(postHoc=True,fixedTraining=True,usesFullOutcomes=True,machineTimeIncluded=False,
        total=result,orders=[combine(rows[k::2]) for k in range(2)],
        sources=[combine([r for r in rows if r['source']==i]) for i in range(3)],paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    f=HERE/'frozen.json'
    if sys.argv[1:]==['--record']:
        with f.open('x',encoding='utf8',newline='\n') as g:json.dump(result,g,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(f.read_bytes())==result

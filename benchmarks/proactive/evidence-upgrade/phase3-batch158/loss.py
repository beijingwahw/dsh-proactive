"""Independent exploratory score from the two fixed arms. The host can score
both after dispatch. A decision can only use its chosen observation."""
import json,gzip,sys
from pathlib import Path
from itertools import product
from collections import defaultdict
ROOT=Path(__file__).resolve().parent
def read(b,name):
    return json.loads((ROOT.parent/f'phase3-batch{b}'/f'{name}.json').read_bytes())
def trace(b,k,m):
    with gzip.open(ROOT.parent/f'phase3-batch{b}'/'traces'/f'{k}-{m}.json.gz') as f:return json.load(f)['days']

def score():
    rows=read(158,'limit')
    assert [(r['batch'],r['panel'],r['allowance']) for r in rows]==list(product([156,158],range(4),[0,105,210,420]))
    table={}
    grid=2**48
    for b in [156,158]:
        runs=read(b,'inputs')
        mode='retain' if b==156 else 'mix'
        metrics=defaultdict(list)
        for k in range(4):
            cases=runs['cases'][k::4]
            baseline=trace(b,k,'mask')
            candidate=trace(b,k,mode)
            for row in rows:
                if (b,k)!=(row['batch'],row['panel']):continue
                floor=actual=accepted=disputed=minimum=original=worst=0
                cap=row['allowance']
                assert len(row['events'])==48
                for i,e in enumerate(row['events'],48):
                    left,right=[json.loads(x[i]['admission']) for x in (candidate,baseline)]
                    a,z=left['plan']['selected'],right['plan']['selected']
                    # Both historical arms paid exactly one read on every test day.
                    assert a is not None and z is not None
                    q=e['receipt']
                    allowed=(a!=z and floor+cap>=105)
                    disputed+=int(a!=z)
                    accepted+=int(allowed)
                    sel=a if allowed else z
                    assert q==dict(index=i,first=[v['first'] for v in right['plan']['reference']],
                        baseline=z,proposed=a,selected=sel,probabilities=[0]+[int(j==sel) for j in range(len(cases))],
                        before=floor,reserved=105*int(allowed))
                    assert e['source']==(left if allowed else right)['key']
                    # Independently enumerate realized rescue and the maximum
                    # compatible with observing only the reference.
                    def lift(j):
                        first=q['first'][j]
                        draw=cases[j]['draws'][i][1]
                        x=cases[j]['values'][i]
                        possible=grid//20<=draw<19*grid//20 and x[first]>1000
                        return int(possible and x[1-first]<=1000),int(possible)
                    va,_=lift(a)
                    vz,can=lift(z)
                    original+=105*(va-vz)
                    worst=min(worst,original)
                    delta=105*(va-can) if allowed else 0
                    floor+=delta
                    actual+=105*(lift(sel)[0]-vz)
                    minimum=min(minimum,actual)
                    assert -cap<=floor<=actual
                    assert e['state']==dict(cursor=i+1,delta=delta,floor=floor)
                metrics[str(cap)].append(dict(delta=actual/10,floor=floor/10,minPrefix=minimum/10,accepted=accepted,
                    disagreements=disputed,unrestricted=original/10,minUnrestricted=worst/10))
        table[str(b)]={cap:dict(panels=values,delta=sum(x['delta'] for x in values),
                    accepted=sum(x['accepted'] for x in values),disagreements=sum(x['disagreements'] for x in values),
                    worstPrefix=min(x['minPrefix'] for x in values),
                    unrestricted=sum(x['unrestricted'] for x in values),
                    worstUnrestricted=min(x['minUnrestricted'] for x in values)) for cap,values in metrics.items()}
    return table
if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    table=score()
    for b,v in table.items():
        for cap,z in v.items():print(b,cap,{k:x for k,x in z.items() if k!='panels'})
    if sys.argv[1:]==['--record']:
        with (ROOT/'loss.json').open('x',newline='\n') as f:json.dump(table,f,indent=2)
    else:assert not sys.argv[1:] and table==read(158,'loss')

"""Post-hoc only. Rescore raw dispatches and forecast errors from archived trials."""
from collections import Counter
import gzip
from hashlib import sha256
import json
from math import fsum
import sys
from window_oracle import HERE,MODES,GRID,HI,LO,UTILITY,base,check

BATCHES=[155,156,158,159,160,162,163,164,165,166,167,168]


def panel(row,batch,k):
    assert row['batch']==batch and row['k']==k and row['modes']==MODES and len(row['history'])==32
    folder=HERE.parent/f'phase3-batch{batch}'
    inputs=json.loads((folder/'inputs.json').read_bytes())
    assert inputs['protocol']==sha256((folder/'protocol.json').read_bytes()).hexdigest()
    cases=inputs['cases'][k::4]
    scores={m:Counter() for m in MODES}
    for m in MODES:scores[m].update(dict(hits=0,first=0,second=0,direct=0,rescues=0,integrated=0.,brier=0.))
    blocks={m:0 for m in MODES}
    for day,group in enumerate(row['history'],64):
        assert group[MODES.index('static')]==group[MODES.index('reset')]
        for mode,r in zip(MODES,group,strict=True):
            action=r['selected']
            assert action is None or type(action)==int and 0<=action<len(cases)
            if day%2==0:blocks[mode]=0
            if mode=='window' and not day%2:assert (action is not None)==(r['advantage']>1e-10)
            if action is not None:
                blocks[mode]+=1
                assert blocks[mode]<=1
                scores[mode]['second' if day%2 else 'first']+=1
            for j,(case,f,p,hit) in enumerate(zip(cases,r['first'],r['predictions'],r['hits'],strict=True)):
                assert f in (0,1) and len(p)==4 and min(p)>=0 and abs(fsum(p)-1)<1e-10
                z=[v<=1000 for v in case['values'][day]]
                d=case['draws'][day][1]
                role=f^int(d>=HI)
                chosen=f^int(d>=(LO if action==j and not z[f] else HI))
                assert type(hit)==bool and hit==z[chosen]
                state=2*int(z[0])+int(z[1])
                scores[mode].update(dict(hits=int(hit),direct=int(z[role]),rescues=int(hit)-int(z[role]),
                    integrated=UTILITY[f+2*int(action==j)][state],
                    brier=fsum((x-int(u==state))**2 for u,x in enumerate(p))))
    for m,s in scores.items():
        s['tasks']=32*len(cases)
        s['logical']=(105*s['hits']-22*s['tasks']-4*(s['first']+s['second']))/10
        assert s['hits']==s['direct']+s['rescues']
    return scores


def main():
    totals={m:Counter() for m in MODES}
    batches={}
    with gzip.open(HERE/'replay.jsonl.gz','rb') as file:
        for batch in BATCHES:
            panels=[panel(json.loads(next(file)),batch,k) for k in range(4)]
            sums={m:Counter() for m in MODES}
            for p in panels:
                for m in MODES:sums[m].update(p[m])
            for m in MODES:totals[m].update(sums[m])
            batches[str(batch)]={m:round(sums['window']['logical']-sums[m]['logical'],6) for m in MODES}
        assert next(file,None) is None
    for m,s in totals.items():
        s['brier']/=s['tasks']
        print(m,s['hits'],s['first'],s['second'],round(s['logical'],3),round(s['integrated'],3),round(s['brier'],5))
    comparisons={}
    for m,x in totals.items():
        ds=[r[m] for r in batches.values()]
        comparisons[m]=dict(wins=sum(d>0 for d in ds),losses=sum(d<0 for d in ds),
            **{key:round(totals['window'][key]-x[key],8) for key in ['logical','integrated','direct','rescues','brier']})
    print('vs myopic',comparisons['myopic'])
    report=dict(postHoc=True,native=False,promotion=False,totals={m:dict(s) for m,s in totals.items()},
        comparisons=comparisons,batches=batches)
    p=HERE/'replay.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as out:json.dump(report,out,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(p.read_bytes()),report)


if __name__=='__main__':main()

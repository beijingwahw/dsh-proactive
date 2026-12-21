"""Exchangeable empirical Bayes prior and leave-one-repository-out hazard.
Only the October training corpus is accessible to the fitter."""
import json,sys,math,hashlib
from pathlib import Path
HERE=Path(__file__).resolve().parent
def fit():
    raw=(HERE.parent/'phase3-batch139'/'corpus.json').read_bytes()
    items=json.loads(raw)
    assert len(items)==51
    seq=[]
    for x in items:
        d=x['archive']
        assert len(d)==36 and all(r[0]<='2026-10-08' for r in d)
        scale=[sum(sorted(r[i] for r in d[:8])[3:5]) for i in (1,2)]
        seq.append([2*int(2000*r[1]//scale[0]<=1000)+int(2000*r[2]//scale[1]<=1000) for r in d[8:]])
    cells=[]
    # Smoothed frequencies. Include both role permutations with equal weight.
    for path in seq:
        a,b,c,d=[(path.count(y)+1)/32 for y in range(4)]
        cells.extend([[a,b,c,d],[a,c,b,d]])
    def loss(h):
        total=0.
        for i,path in enumerate(seq):
            base=[q for j,q in enumerate(cells) if i!=j//2]
            m=[1/len(base)]*len(base)
            for y in path:
                out=[q[y]*p for q,p in zip(base,m)]
                z=math.fsum(out)
                total-=math.log(z)
                m=[(1-h)*p/z+h/len(m) for p in out]
        return total
    grid=[0.,1/128,1/64,1/32,1/16,1/8,1/4,1.]
    scores=list(map(loss,grid))
    return dict(corpus=hashlib.sha256(raw).hexdigest(),cells=cells,grid=grid,losses=scores,
                hazard=grid[scores.index(min(scores))])
if __name__=='__main__':
    out=fit()
    if sys.argv[1:]==['--record']:
        with (HERE/'prior.json').open('x',newline='\n') as f:json.dump(out,f,indent=2)
    else:
        assert not sys.argv[1:] and out==json.loads((HERE/'prior.json').read_bytes())
    print(out['hazard'],out['losses'])

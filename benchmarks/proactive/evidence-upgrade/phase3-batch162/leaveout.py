"""Leave each archive out and recompute collection, prices, assignments,
visible feedback, future learning and payoffs. Conditional diagnostic only.
"""
from concurrent.futures import ProcessPoolExecutor
from collections import Counter
import subprocess,json,sys
from pathlib import Path
# Spawned workers inherit the parent oracle's sibling search paths.
sys.path.insert(0,str(Path(__file__).resolve().parent))
from score_native import read,emit
from agreement_oracle import HERE,base,plan,learn,start,sha
from replay import outcomes

MODES=['agree','shadow','joint','myopic','hold']


def evaluate(row):
    assert HERE==Path(__file__).resolve().parent
    data,protocol=read('inputs'),read('protocol')
    removed,k,m=row['removed'],row['k'],row['mode']
    panel=[c for j,c in enumerate(data['cases'][k::4]) if j!=removed]
    n=len(panel)
    states=start(n)
    spent=0
    hits=last=paid=collect=0
    history={}
    full=read('native')['decisions'][k][m] if removed<0 else None
    assert len(row['days'])==96
    for i,receipt in enumerate(row['days']):
        p=plan(states,m,i,[c['swaps'][i] if i<32 else 0 for c in panel],spent,protocol['tapes'][k][i])
        first=[q['first'] for q in p['quotes']]
        j=p['selected']
        assert receipt[:3]==[first,j,p['writePair']]
        hit,ref,samples=outcomes(first,j,panel,i)
        states=learn(states,m,i,samples,p,history)
        assert receipt[3:]==[sha([s[key] for s in states]) for key in ['allocation','direct']]
        spent+=int(j is not None)
        if 32<=i<48:collect+=sum(hit)
        if i>=48:
            paid+=int(j is not None)
            hits+=sum(hit)
            if i>=72:last+=sum(hit)
            if full is not None:
                actual=full[i-48]
                assert [f+2*int(t==j) for t,f in enumerate(first)]==actual['actions']
                assert hit==actual['hits'] and ref==actual['base']
    assert spent<=64
    return dict(collect=collect,hits=hits,last=last,paid=paid,tenths=105*hits-22*48*n-4*paid)


def main():
    inputs=read('inputs')
    scores=read('native')
    eligible=inputs['eligible']
    raw=subprocess.check_output(['node','--import','tsx',str(HERE/'leaveout.mjs')],cwd=base.ROOT)
    rows=[json.loads(l) for l in raw.splitlines()]
    assert [(p['removed'],p['k'],p['mode']) for p in rows]==[
        (s,k,m) for s in range(-1,len(eligible)) for k in range(4) for m in MODES]
    result={}
    with ProcessPoolExecutor(max_workers=4) as pool:
        for r,stats in zip(rows,pool.map(evaluate,rows),strict=True):
            s=r['removed']
            key='full' if s==-1 else str(eligible[s])
            result.setdefault(key,{}).setdefault(r['mode'],Counter()).update(stats)
    for name,group in result.items():
        for mode,x in group.items():
            x['logical']=x.pop('tenths')/10
            if name=='full':
                assert x['logical']==scores['pooled'][mode]['logical']
            group[mode]=dict(x)
        print(name,[(m,x['hits'],x['paid']) for m,x in group.items()],flush=True)
    fixed={}
    for mode in MODES[1:]:
        fixed[mode]=[sum(x['hits'][i]-y['hits'][i] for panel in scores['decisions']
            for x,y in zip(panel['agree'],panel[mode],strict=True)) for i in range(len(eligible))]
        assert sum(fixed[mode])==scores['differences'][mode]['hits']
    emit('leaveout',dict(exploratory=True,eligible=eligible,fixedPathHitDeltas=fixed,replanned=result))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

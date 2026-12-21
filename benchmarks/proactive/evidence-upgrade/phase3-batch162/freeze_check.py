"""Post hoc factorial check. Hold the posterior fixed after collection.
Separate another 16 direct observations from the extra paid labels.
"""
import json,subprocess
from collections import Counter
from pathlib import Path
from score_native import HERE,read,emit
from agreement_oracle import base,start,plan,learn,check,shuffle,solve
from replay import outcomes,inputs

METHODS=['train','direct','full','rotated']


def evaluate(row,data,cfg,expected):
    k=row['k']
    panel=data['cases'][k::4]
    n=len(panel)
    states=start(n)
    history={}
    spent=0
    for i in range(48):
        p=plan(states,'hold',i,[x['swaps'][i] if i<32 else 0 for x in panel],spent,cfg['tapes'][k][i])
        first=[q['first'] for q in p['quotes']]
        _,_,samples=outcomes(first,p['selected'],panel,i)
        assert samples==row['history'][i]
        states=learn(states,'hold',i,samples,p,history)
        spent+=int(p['selected'] is not None)
    assert spent==16
    versions={'train':history['base'],'direct':states,'full':states,
              'rotated':shuffle(history['base'],history['events'])}
    results={}
    for mode in METHODS:
        mass=[s['direct' if mode=='direct' else 'allocation'] for s in versions[mode]]
        offers=[]
        for offset in range(n):
            proposal=solve(mass,1,False,offset)
            best=proposal['candidates'][proposal['chosen']]
            check(row['rows'][mode][offset],dict(forecast=proposal['forecasts'],action=best['actions']))
            offers.append(best)
        hits=last=paid=direct=0
        for i in range(48,96):
            p=offers[(i-32)%n]
            hit,ref,_=outcomes([x%2 for x in p['actions']],p['selected'],panel,i)
            hits+=sum(hit)
            direct+=sum(ref)
            if i>=72:last+=sum(hit)
            paid+=int(p['selected'] is not None)
        results[mode]=dict(hits=hits,last=last,base=direct,paid=paid,tenths=105*hits-22*48*n-4*paid)
    for field in ('hits','last','base'):
        assert results['full'][field]==expected['hold'][field]
        if row['batch']==162:assert results['train'][field]==expected['frozen'][field]
    return results


def main():
    assert HERE==Path(__file__).resolve().parent
    historical=json.loads((HERE.parent/'phase3-batch161/replay.json').read_bytes())['archives']
    samples=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'freeze-check.mjs')],cwd=base.ROOT))
    groups=[155,156,158,159,160,162]
    assert [(r['batch'],r['k']) for r in samples]==[(b,k) for b in groups for k in range(4)]
    result={}
    for b in groups:
        if b==162:
            data,cfg=read('inputs'),read('protocol')
            expected=read('native')['panels']
        else:
            data,cfg,_=inputs(b)
            expected=historical[str(b)]['panels']
        totals={m:Counter() for m in METHODS}
        panels=[]
        for row in samples:
            if row['batch']!=b:continue
            panel=evaluate(row,data,cfg,expected[row['k']])
            panels.append(panel)
            for m,v in panel.items():totals[m].update(v)
        result[str(b)]=dict(panels=panels,pooled={m:dict(x) for m,x in totals.items()})
        print(b,[x['hits'] for x in totals.values()],[x['paid'] for x in totals.values()])
    emit('frozenComparison',dict(exploratory=True,unit='tenths of logical credit',groups=result))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

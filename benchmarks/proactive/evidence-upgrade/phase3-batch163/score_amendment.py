"""Post-registration correction to the static/reset equality check.
The registered evaluator, eligibility rules, estimates and gates remain unchanged.
"""
import sys,hashlib,json
from math import fsum
from score_native import HERE,base,read,overlap,GRID,trace,evaluate,emit

def equivalent_controls(k,paths,actions):
    assert paths['static']==paths['reset']
    a,b=(trace(k,m)['days'] for m in ('static','reset'))
    differing=0
    for i,(x,y) in enumerate(zip(a,b,strict=True)):
        left,right=[json.loads(z['admission'])['plan'] for z in (x,y)]
        for key in ('quotes','ordering','readProbabilities','selected','remaining','coin'):
            assert left[key]==right[key]
        for key in ('samples','cursor','reads','weights'):
            assert x['state'][key]==y['state'][key]
        if i<48:continue
        for key in ('actions','paired','hits','base','reward'):
            assert actions['static'][i-48][key]==actions['reset'][i-48][key]
        lm,rm=left['menu'],right['menu']
        assert lm['predictions']['paired']==rm['predictions']['paired']
        def used(plan):
            return {tuple(row['actions']):(row['paired'],w) for row,w in
                zip(plan['menu']['table'],plan['lottery']['probabilities'],strict=True)}
        assert used(left)==used(right)
        differing+=int(lm['predictions']['direct']!=rm['predictions']['direct'])
    print('Panel',k,'same live prior, differing shadow forecasts',differing)
    assert differing and actions['static']!=actions['reset']


def score():
    from grade import matches
    import importlib.util
    mod=importlib.util.spec_from_file_location('new_data', HERE/'data.py')
    data=importlib.util.module_from_spec(mod)
    mod.loader.exec_module(data)
    cfg=data.spec()
    for file,digest0 in read('freeze').items():
        assert matches(base.ROOT/file,digest0),file
    inputs=data.materialize()
    assert inputs==read('inputs') and 0<len(inputs['eligible'])<=5
    identity={s['repo'].lower() for s in cfg['sources']}
    assert len(identity)==len(cfg['sources'])==10
    for i in range(125,163):
        file=HERE.parent/f'phase3-batch{i}'/'protocol.json'
        if file.exists():
            assert identity.isdisjoint(s['repo'].lower() for s in json.loads(file.read_bytes()).get('sources',[])
                if type(s)==dict and 'repo' in s)
    scope=overlap(inputs)
    assert all(not any(s[k] for k in ('unknown','previous','training','peers')) for s in scope.values())
    assert read('prior')==base.prior==base.fit.fit()
    assert len(cfg['tapes'])==4 and len(set(map(tuple,cfg['tapes'])))==4
    assert all(len(t)==96 and all(type(x)==int and 0<=x<GRID for x in t) for t in cfg['tapes'])
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    modes=cfg['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        f'{k}-{m}.json.gz' for k in range(4) for m in modes}
    ids,panels,decisions = set(),[],[]
    for k in range(4):
        metrics,paths,actions = {},{},{}
        for m in modes:
            metrics[m],paths[m],actions[m] = evaluate(trace(k,m),m,k,inputs,cfg,digest,ids)
            assert paths[m][:48]==paths['behavior'][:48]
        equivalent_controls(k,paths,actions)
        for i,row in enumerate(actions['behavior']):
            for m in ('minimax','direct','paired','pure','average'):
                for key in ('forecast','minimax','nominal','direct','paired'):
                    assert row[key]==actions[m][i][key]
            assert row['direct']==actions['direct'][i]['actions'] and row['paired']==actions['paired'][i]['actions']
        panels.append(metrics)
        decisions.append(actions)
    totals = {m:{key:round(fsum(row[m][key] for row in panels)/(4 if key.endswith('Brier') else 1),8)
                  for key in panels[0][m]} for m in modes}
    for m,x in totals.items():
        print(m,x['base'],x['rescues'],x['hits'],x['last'],x['logical'],round(x['net'],2))


    emit('native',dict(panels=panels,pooled=totals,decisions=decisions,overlap=scope))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    score()

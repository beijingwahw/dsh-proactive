"""Post hoc diagnostics on the same model and action tapes.
Separate no-purchase ablations from value of buying. Integrate all 24
action draws for the frozen model. Leave one time block out of the
projection to expose concentration. No hardware cost claims.
"""
import gzip
import importlib.util
import json
import sys
from fractions import Fraction
from verify import HERE, load_cases, check, SCOPES
from joint import START, add, both, table, best, GRID, weights, history, value

spec=importlib.util.spec_from_file_location('draws',HERE/'all-draws.py')
draws=importlib.util.module_from_spec(spec)
spec.loader.exec_module(draws)


def replay(case,stats):
    with gzip.open(HERE/'traces'/(case['key']+'-passive.json.gz')) as f:
        rows=json.load(f)['state']['records']
    labels=[tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    training=draws.train(case,labels,rows)
    trained=START
    for i,r in enumerate(rows[:8]):
        j=SCOPES.index(r['decision']['chosenModel'])
        trained=add(trained,j,labels[i][j])
    tape=case['draws'][8:]
    def run(mode):
        s=trained
        choices=[]
        hits=0
        brier=0.
        for k,(_,u) in enumerate(tape):
            if mode=='reset':
                s=START
            _,_,p=table(s)
            cut=int(weights(best(s))[0]*GRID)
            action=int(u>=cut)
            if mode=='full':
                row=rows[k+8]['decision']
                assert row['chosenModel']==SCOPES[action]
                check(row['predictions'],dict(zip(SCOPES,p)))
            choices.append(action)
            y=labels[k+8]
            hits+=y[action]
            brier+=sum((a-b)**2 for a,b in zip(p,y))/2
            if mode!='frozen':
                target=1-action if mode=='shuffled' else action
                s=add(s,target,y[action])
        return dict(hits=hits,brier=brier/16,choices=choices)
    info={a:run(a) for a in ('full','frozen','reset','shuffled')}
    assert info['full']['hits']==stats['arms']['passive']['eval']['hits']
    num=0
    for (s,_),mass in training.items():
        cut=int(weights(best(s))[0]*GRID)
        num+=mass*sum(cut*x+(GRID-cut)*y for x,y in labels[8:])
    assert 0<=num<=16*GRID**9
    return dict(key=case['key'],cohort=case['cohort'],block=case.get('block'),controls=info,
                numeratorFrozen=str(num),expectedFrozen=num/GRID**9)


def check_small():
    # A one-step counterexample to attributing information value from
    # marginals alone. Three joint laws share exactly the same marginals.
    price=Fraction(2,5)
    d=Fraction((19*GRID)//20-GRID//20,GRID)
    same={'common':0,'mixture':Fraction(1,8),'independent':Fraction(1,4)}
    lift={k:float(Fraction(21,2)*d*p-price) for k,p in same.items()}
    check(value(START,1)[6][1],lift['mixture'])
    check(value(START,1,True)[6][1],lift['independent'])
    assert lift['common']<0<lift['mixture']<lift['independent']
    witnesses=[]
    for h in (5,16):
        _,_,_,choice,wait,spend,raw,_,_=value(history('cc'),h)
        witnesses.append(dict(horizon=h,selected=choice,wait=wait,spend=spend,gains=raw))
    assert [w['selected'] for w in witnesses]==[1,0]
    for x in (0,1):
        for y in (0,1):
            p,cells,mu=table(both(START,x,y))
            assert p==(2/3 if x==y else 0)
            check(sum(cells),1.)
            check(cells[2]+cells[3],mu[0])
    return dict(netAtEqualMarginals=lift,reversal=witnesses)


def evaluate():
    _,cases,_=load_cases()
    data=json.loads((HERE/'scores.json').read_bytes())
    grid=json.loads((HERE/'all-draws.json').read_bytes())
    paths=[]
    for c,stats,full in zip(cases,data['paths'],grid['paths'],strict=True):
        assert c['key']==stats['key']==full['key']
        row=replay(c,stats)
        m=full['arms']
        row.update(onlineMinusFrozen=m['passive']['hits']-row['expectedFrozen'],
            expectedNet={a:m['joint']['logicalNet']-m[a]['logicalNet'] for a in ('passive','short','static','masked')},
            actualMinusFrozen=stats['arms']['passive']['eval']['hits']-row['controls']['frozen']['hits'])
        paths.append(row)
    groups={}
    for group in sorted({p['cohort'] for p in paths}):
        batch=[p for p in paths if p['cohort']==group]
        ablations={k:sum(p['controls'][k]['hits'] for p in batch) for k in batch[0]['controls']}
        leave=[]
        if group.startswith('timeout-'):
            assert {p['block'] for p in batch}=={0,1,2}
            for b in range(3):
                sample=[p for p in batch if p['block']!=b]
                assert len(sample)==6
                leave.append({a:sum(x['expectedNet'][a] for x in sample) for a in sample[0]['expectedNet']})
        groups[group]=dict(observedTapeHits=ablations,expectedOnlineMinusFrozen=sum(x['onlineMinusFrozen'] for x in batch),
                           omitBlock=leave)
    return dict(classification='post hoc. No-purchase policy replays on fixed files, no machine costs. Per-path frozen denominators equal GRID**9.',
                witness=check_small(),cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'controls.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print(result['cohorts'])

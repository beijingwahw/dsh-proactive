"""Post hoc matched-model controls. Replay verified, exogenous files.
The same realized training actions and 48-bit draws are shared. No inspection.
Freeze stops feedback after training (time still advances). Swap changes
only the destination of each revealed label, starting in training.
"""
import gzip
import json
import sys
from verify import HERE, load_cases, check
from temporal import CUT, best, model
from draws import add, prob, START
from itertools import product

MODES=('full','freeze','reset','swap')


def verify_arithmetic():
    # Independently check every pattern of missed/binary observations over
    # eight slots and longer histories that actually activate the detector.
    crossing=0
    def compare(seq):
        nonlocal crossing
        s=START
        events=()
        for t,z in enumerate(seq):
            if z is not None:
                events+=((t,z),)
                s=add(s,t,z)
        n,w,last,z,a,b,d,active=s
        ref=model(events,len(seq),'gated')
        assert (n,w,active)==(ref['n'],ref['wins'],ref['active'])
        assert (a/d,b/d)==(ref['stayLikelihood'],ref['flipLikelihood'])
        assert prob(s,len(seq))==ref['forecast']
        crossing+=active
    for seq in product((None,0,1),repeat=8):compare(seq)
    for n in range(9,24):
        for start in [0,1]:
            for period in [1,2,n//2]:
                for gap in [0,3,5]:
                    compare([None if gap and i%gap==0 else start^(i//period%2) for i in range(n)])
    assert crossing>0
    return crossing


def contrast(c):
    with gzip.open(HERE/'traces'/(c['key']+'-passive.json.gz')) as f:
        tape=json.load(f)['state']['records']
    labels=[[int(0<=v<=1000) for v in row] for row in c['values']]
    arms={}
    for mode in MODES:
        hist=[[],[]]
        choices=[]
        goals=[]
        loss=[]
        for t,r in enumerate(tape):
            if t<8:
                j=int(r['decision']['chosenModel'][1])
            else:
                if mode=='reset':hist=[[],[]]
                p=[model(tuple(h),t,'gated')['forecast'] for h in hist]
                j=int(c['draws'][t][1]>=CUT[best(p)])
                if mode=='full':
                    check(r['priorDecision']['predictions'],dict(zip(('s0','s1'),p)))
                    assert j==int(r['decision']['chosenModel'][1])
                choices.append(j)
                goals.append(labels[t][j])
                loss.append((p[j]-labels[t][j])**2)
            y=labels[t][j]
            if t<8 or mode=='full':assert y==int(r['verdict']['goalAchieved'])
            if mode!='freeze' or t<8:
                hist[1-j if mode=='swap' else j].append((t,y))
        arms[mode]=dict(choices=choices,hits=sum(goals),brierSum=sum(loss))
    return dict(key=c['key'],cohort=c['cohort'],arms=arms)


def evaluate():
    active=verify_arithmetic()
    rows=[contrast(c) for c in load_cases()[1]]
    groups={}
    for k in sorted({r['cohort'] for r in rows}):
        data=[r['arms'] for r in rows if r['cohort']==k]
        groups[k]={}
        for m in MODES:
            hits=sum(r[m]['hits'] for r in data)
            groups[k][m]=dict(hits=hits,brier=sum(r[m]['brierSum'] for r in data)/(16*len(data)),
                different=sum(a!=b for r in data for a,b in zip(r[m]['choices'],r['full']['choices'],strict=True)),
                fullMinusControl=10.5*(sum(r['full']['hits'] for r in data)-hits))
    return dict(scope='Post hoc, no paid reads. Full minus control in logical credits, no CPU or wall charge. Brier on chosen file.',
                activeChecks=active,cohorts=groups,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'controls.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    for k,v in result['cohorts'].items():print(k,{m:a['hits'] for m,a in v.items()})

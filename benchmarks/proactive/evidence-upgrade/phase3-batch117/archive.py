"""Independent lookup using raw per-file event lists and the sealed model."""
from fractions import Fraction as F
import hashlib
import json
from pathlib import Path
from temporal import best,law,S

HERE=Path(__file__).resolve().parent
TABLE=json.loads((HERE/'model.json').read_bytes())
DIGEST=hashlib.sha256((HERE/'model.json').read_bytes().strip()).hexdigest()
ARCHIVE={'learned':'archived-value.v1','masked':'archived-value.v1','passive':'archived-value.v1',
         'first':'archived-first.v1','omitted':'archived-first.v1','shifted':'archived-shift.v1'}


def predict(hist,t,arm,model,p):
    n=24-t
    j=best(p)
    counts=[(len(h),sum(y for _,y in h)) for h in hist]
    split=[F(w+1,k+2) for k,w in counts]
    kind='empty' if sum(w for k,w in counts)==0 else 'close' if abs(split[1]-split[0])<=F(1,10) else 'apart'
    stage='early' if t<16 else 'late'
    variant='shifted' if arm=='shifted' else 'learned'
    values=[]
    for i in range(2):
        k='/'.join([variant,stage,kind,'preferred' if i==j else 'other'])
        values.append(dict(key=k,**TABLE['cells'][k]))
    assert len(hist[0])+len(hist[1])==t
    hidden='terminal' if n==1 else 'temporal' if any(z['active'] for z in model['arms']) else None
    keys=['none'] if hidden else ['none','inspect:s0','inspect:s1']
    choice='none'
    if hidden:
        values=[]
        reason=hidden
    elif arm in ('first','omitted'):
        if t==8:choice='inspect:'+S[1-j]
        reason='scheduled' if t==8 else 'passed'
    else:
        candidates=[k for k,v in enumerate(values) if v['blocks']>=2 and v['minimum']>0 and v['net']>0]
        if candidates:
            target=max(candidates,key=lambda k:values[k]['net'])
            reason='buy'
            choice='inspect:'+S[target]
        else:
            reason='support' if max(v['blocks'] for v in values)<2 else 'value'
    quote=dict(version=ARCHIVE[arm],remainingTasks=n,horizon=n,currentActionLocked=True,terminal=n==1,
        consumer='action-only-feedback.v1' if arm in ('masked','omitted') else 'verified-pair.v1',returnBoundClaimed=False,
        archive=dict(version='archived-returns.v1',digest=DIGEST,variant=variant,stage=stage,kind=kind,
            reason=reason,target='remaining-logical-net-vs-no-purchase.v1',cells=values))
    return choice,quote,dict(zip(keys,[0.]+[v['net'] for v in values],strict=True)),sum(a*b for a,b in zip(law(j),p))

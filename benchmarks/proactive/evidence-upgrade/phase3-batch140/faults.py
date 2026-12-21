"""Counterexamples for the independent scorer. No files are modified."""
from copy import deepcopy
import json
import verify as v


def reject(fn,*args):
    try:fn(*args)
    except AssertionError:return
    raise AssertionError('corruption accepted')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    folder=v.HERE.parent/'phase3-batch139'
    i=next(i for i,r in enumerate(json.loads((folder/'inputs.json').read_bytes())['cases'])
           if r['key']=='2ae019dbd5adfd06')
    case=json.loads((folder/'inputs.json').read_bytes())['cases'][i]
    original=json.loads((folder/'scores.json').read_bytes())['paths'][i]['scores']['adapt']['path'][32:]
    data=json.loads((v.HERE/'139-adapt.json').read_bytes())['rows']
    row=data[i]
    words=v.score_actions(row,case,original,None)
    x=v.explain(row,words)
    assert x['anchor']==2 and x['retained']==12 and x['naive']==0
    assert all(w==words[-1] for m,w in enumerate(words) if m&12==12)
    assert all(any(words[m]!=words[-1] for m in range(len(words)) if m&b==b) for b in [1<<j for j in range(9)])
    for tweak in (
        lambda r:r['hits'].__setitem__(3,r['hits'][3]+1),
        lambda r:r['actions'].__setitem__(4,hex(words[4]^(1<<3))),
        lambda r:r['times'].__setitem__(0,4),
        lambda r:r['actions'].pop()
    ):
        bad=deepcopy(row)
        tweak(bad)
        reject(v.score_actions,bad,case,original,None)
    for tweak in (
        lambda r:r['events'][1].update(shapley=0),
        lambda r:r['events'][8].update(first=63),
        lambda r:r['events'][0].update(pivotal=0),
        lambda r:r.update(half=0),
        lambda r:r['bySize'].__setitem__(1,999)
    ):
        bad=deepcopy(row)
        tweak(bad)
        reject(v.explain,bad,words)
    # An action appears before the extra label, even if the hit is tied.
    bad=words[:]
    bad[1]^=1
    reject(v.explain,row,bad)
    empty=next(r for r in data if r['key']=='84d73b867aa4e546')
    o=v.explain(empty,[int(empty['actions'][0],16)])
    assert o['action']==o['reward']==o['anchor']==o['gain']==0 and o['paths']==1
    print('10 corruptions rejected, empty game and two-label necessity verified')

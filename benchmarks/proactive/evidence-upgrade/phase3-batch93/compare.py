"""Semantic recovery check and adversarial checks against an internally consistent evidence chain."""
import argparse
import base64
import copy
import json
from pathlib import Path
from grade import grade, study
from score import encode, parse, path_score, protocol, sha, unpack, windows


def paths(run):
    yield from run['policies'].items()
    for fork in run['forks']:
        for key in ('common','noPurchase','visible','masked','skipped'):
            yield f"{fork['index']}/{key}",fork[key]


def idmap(run):
    mapping={}
    for name,path in paths(run):
        for raw in path['rows']:
            r=parse(raw);d=r['decision'];slot=name+'/'+str(d['context']['window']['index'])
            mapping[d['id']]=slot
            if r['grant']:mapping[r['grant']['record']['attempts'][0]['id']]=slot+'/attempt'
    return mapping


def canonical(raw, mapping):
    r=parse(raw);d=r['decision'];stats=d['context']['statistics']
    d['id']=mapping[d['id']]
    align=lambda pairs:[[mapping[a],mapping[b]] for a,b in pairs]
    stats['globalOrigins']=align(stats['globalOrigins'])
    stats['localOrigins']={n:align(p) for n,p in stats['localOrigins'].items()}
    if stats['lookahead']:stats['lookahead']['pairs']=align(stats['lookahead']['pairs'])
    g=r['grant']
    if g:
        goal=parse(g['goal'])
        for k in ('sourceDecision','attempt'):goal[k]=mapping[goal[k]]
        g['goal']=goal
        att=g['record']['attempts'][0]
        for k in ('receiptId','id'):att[k]=mapping[att[k]]
    event=r['settled'];del event['decision']
    for costs in (r['costs'],event['costs']):
        for k in ('reasoningMs','waitingMs','actionMs'):del costs[k]
    del r['original'],r['previous']
    return r


def faults(provider,run):
    path=run['policies']['range'];calendar=windows(provider);rows=list(map(parse,path['rows']))
    idx=next((j for j,r in enumerate(rows) if r['decision']['context']['statistics']['lookahead']),None)
    if idx is None:return []
    checked=[]
    for fault in ('omit-read-cost','award-skip'):
        prior=path['seedAnchor'];bad=copy.deepcopy(path)
        for j,original in enumerate(path['rows']):
            r=parse(original)
            if j==idx:
                if fault=='omit-read-cost':
                    d=r['decision'];v=d['context']['statistics']['lookahead'];v['readQ']+=protocol['price'];v['advantage']+=protocol['price']
                    r['original']=base64.b64encode(encode(d).encode()).decode();r['settled']['decision']=d
                else:r['settled'].update(outcome=1,quality=1)
            if j<idx:
                # Preserve exact physical bytes of the original training checkpoint.
                prior=sha(base64.b64decode(original));continue
            r['previous']=prior
            raw=encode(r).encode();bad['rows'][j]=base64.b64encode(raw).decode();prior=sha(raw)
        bad['anchor']=prior
        try:path_score(provider,calendar,bad,0,len(calendar),'range',([],None),(set(),set()))
        except AssertionError:checked.append(fault)
        else:raise AssertionError('accepted '+fault)
    return checked


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('resumed',type=Path);ap.add_argument('other',type=Path)
    args=ap.parse_args()
    a,b=study(args.resumed),study(args.other)
    for p in protocol['streams']:
        x,y=(unpack(d/(p+'.json.gz')) for d in (args.resumed,args.other))
        one,two=idmap(x),idmap(y)
        assert one.keys().isdisjoint(two.keys()) and a[p]['strata']==b[p]['strata'] and a[p]['net']==b[p]['net']
        for f,g in zip(x['forks'],y['forks'],strict=True):
            for key in ('sharedReceipt','rootDecision'):assert one[f[key]]==two[g[key]]
            assert f['strata']==g['strata']
        n=0
        for (k,v),(j,z) in zip(paths(x),paths(y),strict=True):
            assert k==j and bool(v['restored'])==(k in x['policies']) and z['restored'] is None
            for u,s in zip(v['rows'],z['rows'],strict=True):
                assert canonical(u,one)==canonical(s,two),(p,k)
                n+=1
        assert n==a[p]['decisions']==b[p]['decisions']
        print(p,n,'semantic decisions',faults(p,x))

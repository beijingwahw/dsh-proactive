"""Post-hoc evidence retrieval on immutable repetitions only.
The reference grader first checks every physical revision. This experiment
reads only validated action results or paid inspection receipts from that
same task and treatment-independent file version. No hidden validity flags.
"""
from functools import lru_cache
from itertools import product
import gzip
import json
import sys

from estimate import view, reference
from game import region, pref, update, counts, project, initial
from verify import HERE, INPUTS, PROTOCOL, sha, ARMS, score, load_cases


def completions(rows):
    # A passive actor can differ at the inspection itself (where both
    # relevant labels are known) and in at most four final windows.
    choices=[]
    for i,r in enumerate(rows):
        if i>=20 and (not r['inspected'] or r['inspected'][0]==r['chosen']):
            choices.append((i,1-r['chosen']))
    assert len(choices)<=4
    candidates=[]
    for bits in product((0,1),repeat=len(choices)):
        state=(project(initial),)*2
        diff=0
        for i,r in enumerate(rows):
            forced=region(r['draw'])
            j=pref(state,counts(i)) if forced is None else forced
            if j==r['chosen']:y=r['hit']
            elif r['inspected'] and r['inspected'][0]==j:y=r['inspected'][1]
            else:y=bits[choices.index((i,j))]
            diff+=r['hit']-y
            assert diff>=0
            state=update(state,j,y)
        candidates.append((bits,diff))
    assert sorted({v for b,v in candidates})==reference(rows)['possibleHits']
    return choices,tuple(candidates)


@lru_cache(None)
def decision(worlds,available):
    """Minimize worst-case number of lookups. A split must improve
    worst-case uncertainty or produce a shorter exact decision tree.
    No branch can inspect the answer before selecting its next test.
    """
    outcomes={y for b,y in worlds}
    if len(outcomes)==1:return 0,0,None
    options=[(max(outcomes)-min(outcomes),0,None)]
    for j in available:
        branches=[tuple(w for w in worlds if w[0][j]==v) for v in (0,1)]
        if not all(branches):continue
        rest=tuple(i for i in available if i!=j)
        sub=[decision(group,rest) for group in branches]
        options.append((max(r[0] for r in sub),1+max(r[1] for r in sub),j))
    return min(options)


def solve(row,receipts):
    choices,worlds=completions(row)
    ideal=decision(worlds,tuple(range(len(choices))))
    available=tuple(i for i,c in enumerate(choices) if c in receipts)
    feasible=decision(worlds,available)
    links=[]
    while True:
        _,_,j=decision(worlds,available)
        if j is None:break
        i,k=choices[j]
        value,source=receipts[i,k]
        links.append(dict(window=i,scope='s'+str(k),value=value,**source))
        worlds=tuple(w for w in worlds if w[0][j]==value)
        available=tuple(x for x in available if x!=j)
        assert worlds
    remaining=sorted({y for b,y in worlds})
    assert remaining[-1]-remaining[0]<=feasible[0] and len(links)<=feasible[1]
    return dict(idealWorstDepth=ideal[1],availableWorstDepth=feasible[1],
        unresolvedWidth=feasible[0],lookups=links,remaining=remaining)


def collect(groups,arms):
    evidence={}
    for a,name,rows in groups:
        if a not in arms:continue
        for i in range(20,24):
            r=rows[i]
            for field,pair in [('action',(r['chosen'],r['hit'])),('inspection',r['inspected'])]:
                if pair is None:continue
                scope,value=pair
                src=dict(trace=name,kind=field,decision=r['id'] if field=='action' else r['info'])
                if (i,scope) in evidence:assert evidence[i,scope][0]==value
                else:evidence[i,scope]=value,src
    return evidence


def resolve():
    # Only use the protocol for identity. Input and action tape equality
    # are independently enforced by verify.py at the scoring boundary.
    assert sha((HERE/'protocol.json').read_bytes())==PROTOCOL
    spec,cases=load_cases()
    frozen=json.loads((HERE/'scores.json').read_bytes())
    assert frozen['inputs']==INPUTS
    groups={}
    for a in ARMS:
        for m,r,case in zip(spec['cases'],frozen['readings'][a]['logs'],cases,strict=True):
            name=r['trace']
            assert name==m['key']+'-'+a+'.json.gz'
            assert (m['base'],m['order'])==(r['base'],r['order'])
            with gzip.open(HERE/'traces'/name) as f:t=json.load(f)
            assert (t['inputs'],t['protocol'],t['key'],t['arm'])==(INPUTS,PROTOCOL,m['key'],a)
            # Check immutable membership, physical receipts and the actual outcomes before joining.
            assert score(spec,case,a,t)==r['scores']
            rows=view(t['state']['records'])
            groups.setdefault((m['base'],m['order']),[]).append((a,name,rows))
    for group in groups.values():
        assert len(group)==8
        assert len({tuple(r['draw'] for r in rows) for a,n,rows in group})==1
    cases=[]
    for a in ARMS:
        for r in frozen['readings'][a]['logs']:
            if len(r['bounds']['possibleHits'])==1:continue
            group=groups[r['base'],r['order']]
            row=next(rows for g,n,rows in group if n==r['trace'])
            others=[z for z in group if z[1]!=r['trace']]
            assert reference(row)==r['bounds']
            assert solve(row,{})['remaining']==r['bounds']['possibleHits']
            same=solve(row,collect(others,[a]))
            joint=solve(row,collect(others,ARMS))
            cases.append(dict(arm=a,trace=r['trace'],matched=r['matched'],base=r['base'],order=r['order'],
                initial=r['bounds']['possibleHits'],same=same,joint=joint))
    return dict(postHoc=True,immutableReplaysOnly=True,extraFileReads=0,
        repetitionsAreNotIndependentTasks=True,armCounts={a:sum(c['arm']==a for c in cases) for a in ARMS},
        sameResolved=sum(len(c['same']['remaining'])==1 for c in cases),
        jointResolved=sum(len(c['joint']['remaining'])==1 for c in cases),
        lookups=sum(len(c['joint']['lookups']) for c in cases),cases=cases)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=resolve()
    # Check the retained set against paired truth after all searches.
    truth=json.loads((HERE/'comparison.json').read_bytes())
    for c in result['cases']:
        s=next(t for t in truth['arms'][c['arm']]['calibrated'] if t['trace']==c['trace'])
        for mode in ['same','joint']:
            assert s['immediate']+s['later'] in c[mode]['remaining']
    file=HERE/'resolution.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print({k:v for k,v in result.items() if k!='cases'})

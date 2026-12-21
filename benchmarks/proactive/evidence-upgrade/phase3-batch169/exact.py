"""Rational brute force over disclosure symbols, not over unobserved true states."""
import json
import runpy
from fractions import Fraction as F
from itertools import product
from pathlib import Path

HERE=Path(__file__).resolve().parent
old=runpy.run_path(str(HERE.parent/'phase3-batch161/counter.py'))
actions,tree=old['actions'],old['tree']


def solve(streams):
    local=[[tree(s,a) for a in range(4)] for s in streams]
    result={}
    for a in actions(len(streams)):
        now=sum(row[j][0] for row,j in zip(local,a,strict=True))
        later=list(product((0,1),repeat=len(a))) if max(a)>=2 else actions(len(a))
        expectation=F()
        for path in product(*(row[j][1] for row,j in zip(local,a,strict=True))):
            probability=F(1)
            for p,_ in path:probability*=p
            expectation+=probability*max(sum(values[k] for (_,values),k in zip(path,t,strict=True)) for t in later)
        result[a]=(now,expectation)
    return result


def tables():
    yield old['example']()
    yield [[[F(x,100) for x in row] for row in [(89,1,1,9),(2,8,80,10)]]]
    yield [[[F(x,100) for x in row] for row in [(49,1,1,49),(1,49,49,1)]]]
    yield [[[F(x,100) for x in row] for row in [(25,25,25,25),(25,25,25,25)]]]


def output():
    fixtures=[]
    for streams in tables():
        r=solve(streams)
        wait=max(sum(v) for k,v in r.items() if max(k)<2)
        buy=max(sum(v) for k,v in r.items() if max(k)>=2)
        fixtures.append(dict(rows=[[[float(x) for x in row] for row in s] for s in streams],
            values={''.join(map(str,k)):list(map(float,v)) for k,v in r.items()},advantage=float(buy-wait)))
    return fixtures


if __name__=='__main__':
    tests=output()
    assert tests[0]['advantage']>.30 and tests[1]['advantage']<-.11
    assert max(v[0] for k,v in tests[1]['values'].items() if int(k)>=2)>tests[1]['values']['0'][0]
    assert tests[3]['advantage']==0
    print(json.dumps(tests))

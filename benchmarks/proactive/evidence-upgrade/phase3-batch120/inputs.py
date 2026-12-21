"""Rebuild independent pre-2026 training data from the public snapshot archives."""
from collections import defaultdict
from pathlib import Path
import json
import hashlib
from source import HERE, registration, protocol, PROTOCOL, parse, observations, series

def development():
    d=registration()['development']
    records={}
    index=defaultdict(set)
    for i in range(107,118):
        root=HERE.parent/f'phase3-batch{i}/upptime'
        for k,raw in json.loads((root/'snapshots.json').read_bytes()).items():
            assert records.setdefault(k,raw)==raw
        path=root/'index.json'
        if path.is_file():
            for k,rows in json.loads(path.read_bytes()).items():index[k].update(map(tuple,rows))
    days=defaultdict(dict)
    for name in d['sites']:
        last={}
        for stamp,digest in sorted(index[name]):
            if stamp[:10]<=d['until']:last[stamp[:10]]=digest
        for day,digest in last.items():
            k=digest+'/history/'+name+'.yml'
            if k in records and (value:=parse(records[k])) is not None:days[day][name]=value
    eligible=sorted(day for day,row in days.items() if len(row)==3)
    assert len(eligible)>=480
    return [dict(day=t,values=[days[t][k] for k in d['sites']]) for t in eligible[-480:]]

def materialize(archive):
    spec=registration() if archive else protocol()
    samples=development() if archive else observations(spec['source'])
    if not archive:assert samples[0]['day']>spec['development']['until']
    cases=[]
    for c in spec['archive' if archive else 'cases']:
        values=series(c,samples)
        if c.get('order'):values=[r[::-1] for r in values]
        cases.append(dict(key=c['key'],draws=c['draws'],values=values))
    arms=['lottery'] if archive else [spec['candidate'],*spec['controls']]
    return dict(protocol=PROTOCOL,arms=arms,train=8,evaluate=16,budget=spec['budget'],cases=cases)

if __name__=='__main__':
    import sys
    archive=sys.argv[1:]==['--archive']
    target=HERE/('archive.json' if archive else 'inputs.json')
    with target.open('x',encoding='utf8',newline='\n') as f:json.dump(materialize(archive),f,separators=(',',':'))
    print(hashlib.sha256(target.read_bytes()).hexdigest())

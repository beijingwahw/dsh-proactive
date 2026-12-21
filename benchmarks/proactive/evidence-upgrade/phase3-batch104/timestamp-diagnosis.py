"""Exploratory publication-time transfer; strictly causal feature lookup from the public registry index."""
from bisect import bisect_left
import gzip
import json
from study import base,corpus_for,discover,here,old,previous


def public_versions(index, provider, windows):
    releases = sorted((t,tuple(map(int,v.split('.')))) for t,v,*_ in index[provider])
    dates,latest = [],[]
    maximum = None
    for t,v in releases:
        maximum = v if maximum is None else max(maximum,v)
        dates.append(t)
        latest.append('.'.join(map(str,maximum)))
    publication = {(n,v):t for n,rows in index.items() for t,v,*_ in rows}
    assigned = {}
    for w in windows:
        for n,v in w['candidates']:
            t = publication[n,v]
            assert t <= w['at']
            i = bisect_left(dates,t)
            # A tied timestamp supplies no ordering between those two publications.
            assigned[n,v] = latest[i-1] if i and (i == len(dates) or dates[i] != t) else None
    return assigned


def replay(data,provider,asof):
    paid,past,trace = [],[],[]
    scores = {}
    for w in data['streams'][provider]:
        if not w['candidates']:
            continue
        phase = 'training' if w['at'] <= base.split else 'evaluation'
        m = scores.setdefault(phase,dict(reads=0,alerts=0,net=0.))
        lag = old.target(w,paid)
        conditional = {base.skip:0}
        provenance = {}
        for n,v in w['candidates']:
            sources = [r for r in paid if r['name']==n and r['outcome']['usable'] and
                       r['consumerVersion'].split('.')[0]==v.split('.')[0] and asof[n,r['consumerVersion']] is not None]
            matched = sum(r['outcome']['declaration']==asof[n,r['consumerVersion']] for r in sources)
            weight = matched/(2+len(sources)) if asof[n,v] is not None else 0.
            provenance[n] = dict(upstreamAtPublication=asof[n,v],matches=matched,weight=weight,sources=[r['id'] for r in sources])
            conditional[n] = (1-weight)*lag['candidates'][n]['probability'] + weight*int(asof[n,v]!=w['version'])
        c,_,f,_,_,contract = base.plan(w,paid,past,'delivery-pin-probe',target_model=lambda *_:conditional)
        c = discover(w,past,contract['available'],c)['probe'] or c
        rid = 'asof.'+str(w['at'])
        gain = 0.
        if c != base.skip:
            row = old.record(data,provider,w,c,rid)
            paid.append(row)
            m['reads'] += 1
            m['alerts'] += row['outcome']['hit']
            gain = row['outcome']['hit']-base.price
            m['net'] += gain
        trace.append(dict(at=w['at'],choice=c,predictions=f,provenance=provenance,available=contract['available'],gain=gain))
        past.append(old.slot(w,c,f,rid))
    return dict(metrics=scores,trace=trace)


def evaluate(panel):
    location = {'primary':here,'development':previous,'replication':here/'replication'}[panel]
    index = json.loads(gzip.decompress((location/'registry-index.json.gz').read_bytes()))
    data = corpus_for(panel)
    return {p:replay(data,p,public_versions(index,p,ws)) for p,ws in data['streams'].items()}


def cases():
    index = {'p':[(1,'2.0.0'),(2,'1.3.0'),(4,'3.0.0')], 'c':[(0,'0.1.0'),(3,'0.2.0'),(4,'0.3.0'),(5,'0.4.0')]}
    windows = [dict(at=6,candidates=[('c',v) for _,v in index['c']])]
    assert public_versions(index,'p',windows) == {('c','0.1.0'):None,('c','0.2.0'):'2.0.0',
        ('c','0.3.0'):None,('c','0.4.0'):'3.0.0'}

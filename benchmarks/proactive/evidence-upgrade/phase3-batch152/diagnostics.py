"""Verify diagnostics against task labels, complete trajectories, and both score files."""
from score import read,old,b,check,HERE,emit
from statistics import correlation,mean
from math import fsum
import json
def association():
    rows=[]
    for x in read('../phase3-batch139/corpus'):
        t=x['archive']
        sides=[]
        for k in [1,2]:
            scale=sum(sorted(y[k] for y in t[:8])[3:5])
            series=[int(2000*y[k]//scale<=1000) for y in t[8:]]
            sides.append([v-mean(series) for v in series])
        rows.extend(zip(*sides))
    assert len(rows)==1428
    return correlation(*zip(*rows))

def study():
    data=read('inputs')
    pri=read('prior')
    base=read('scores')
    extra=read('edge-scores')
    assert base['inputs']==extra['inputs']==old.sha((HERE/'inputs.json').read_bytes())
    assert base['protocol']==extra['protocol']==data['protocol']
    rows={}
    for m in extra['pooled']:
        group={}
        for before,after in zip(base['series'],extra['series'],strict=True):
            assert before['key']==after['key'] and before['source']==after['source']
            v=group.setdefault(str(before['source']),dict(readsSaved=0,changedActions=0,changedHits=0))
            for x,y in zip(before['scores'][m]['path'][32:],after['scores'][m]['path'][32:],strict=True):
                v['readsSaved']+=int(bool(x[0]))-int(bool(y[0]))
                v['changedActions']+=int(x[2]!=y[2])
                v['changedHits']+=int(x[3]!=y[3])
        delta={k:round(extra['pooled'][m][k]-base['pooled'][m][k],8)
               for k in ('reads','hits','later','net','logical','brier','logLoss','expected')}
        assert sum(x['readsSaved'] for x in group.values())==-delta['reads']
        check(delta['logical'],10.5*delta['hits']-.4*delta['reads'])
        rows[m]=dict(bySource=group,difference=delta)
    training=set(x['repo'].lower() for x in read('../phase3-batch139/corpus'))
    archived=read('archive')
    groups={}
    for n in range(145,152):
        folder=HERE.parent/('phase3-batch'+str(n))
        verify=b.module('previous_schedule'+str(n),folder/'data.py')
        earlier=verify.materialize()
        assert earlier==read('../phase3-batch'+str(n)+'/inputs')
        cfg=verify.spec()
        for u in earlier['eligible']:
            name=cfg['sources'][u]['repo'].lower()
            assert name not in training and name not in groups
            groups[name]=n
    assert len(groups)==33 and len(archived['series'])==4*len(groups)
    for item in archived['series']:assert groups[item['repo'].lower()]==item['batch']
    for m,r in archived['pooled'].items():
        for k in ['hits','later','reads','delayed']:
            assert sum(x['scores'][m][k] for x in archived['series'])==r[k]
        check(r['logical'],10.5*r['hits']-2.2*64*132-.4*r['reads'])
    offsets=read('offsets')['groups']
    assert [(x['sample'],x['offset']) for x in offsets]==[(s,j) for s in ('previous','current') for j in range(4)]
    for sample in offsets:
        items=sample['scores']
        assert len(items)==(132 if sample['sample']=='previous' else 32)
        for m,r in sample['pooled'].items():
            for k in ['hits','later','reads']:
                assert sum(x['rows'][m][k] for x in items)==r[k]
            check(r['logical'],10.5*r['hits']-2.2*60*len(items)-.4*r['reads'])
    labels={}
    for i in data['eligible']:
        cases=[c for c in data['cases'] if any(t['source']==i and t['key']==c['key'] for t in read('protocol')['cases'])]
        assert len(cases)==4
        values=cases[0]['values']
        labels[str(i)]={section:[sum(v[k]<=1000 for v in t) for k in (0,1)]
                        for section,t in [('train',values[:32]),('eval',values[32:])]}
    return dict(postHoc=True,ceiling=max(row[0] for row in pri['cells']),centered=association(),
                edge=rows,labels=labels,archivedRepos=len(groups))
if __name__=='__main__':
    result=study()
    print(result['edge']['adaptive'],result['centered'])
    emit('diagnostics',result)

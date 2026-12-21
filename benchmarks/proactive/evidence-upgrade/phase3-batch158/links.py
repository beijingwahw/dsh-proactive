"""Registered finite-population bounds. No outcomes from the alternate native runs.
Link by source snapshot and calibration lineage within an exogenous replay only."""
from pathlib import Path
from collections import Counter
from hashlib import sha256
import json, runpy
HERE=Path(__file__).resolve().parent
def read(name):return json.loads((HERE/(name+'.json')).read_bytes())
def digest(obj):return sha256(json.dumps(obj,sort_keys=True,separators=(',',':')).encode()).hexdigest()
GRID=2**48
def metadata():
    # No target bytes or outcomes. Reconstruct paths from dated commit metadata.
    # The calibration dates are the first eight valid days in the original archive.
    # The normalized scale is invariant to panel order per source (checked by grade.py).
    cfg=read('protocol')
    inputs=read('lineage')
    data=runpy.run_path(str(HERE/'data.py'))
    assert inputs['protocol']==data['PROTOCOL'] and cfg==data['spec']()
    out={}
    for j,src in enumerate(inputs['eligible']):
        spec=cfg['sources'][src]
        names=dict(data['days'](src,spec))
        for i in range(48,96):
            date=inputs['dates'][i-32]
            for panel in range(4):
                case=cfg['cases'][4*src+panel]
                assert case['order']==panel%2 and case['source']==src
                assert case['key']==inputs['cases'][4*j+panel]['key']
                for role in (0,1):
                    slot=role^case['order']
                    out[panel,i,j,role]=dict(repo=spec['repo'],date=date,source=src,site=spec['sites'][slot],
                        snapshot=names[date][slot],calibration=digest([inputs['protocol'],src,slot,'median8','normalized1000']),
                        metric='valid-config-change.v1',tenant='paired')
    return out

def estimate(rows,links,view):
    assert view in ('direct','all','isolated')
    known={}
    origin={}
    def witness(k,label,op):
        assert type(label)==bool and isinstance(op,str) and op
        if k in known:assert known[k]==label
        known[k]=label
        origin.setdefault(k,op)
    terms=[]
    fees=0
    for row in rows:
        p=row['plan']
        panel,i=row['panel'],row['index']
        for j,f in enumerate(row['facts']):
            def identity(role):
                m=links[panel,i,j,role]
                return digest([m,panel if view=='isolated' else None])
            first=p['quotes'][j]['first']
            ref=first^int(f['draw']>=19*GRID//20)
            if ref==f['chosen']:witness(identity(ref),f['hit'],f['operation'])
            else:
                assert f['inspected'] is False and p['selected']==j
                witness(identity(ref),False,f['inspection'])
            if view!='direct':
                witness(identity(f['chosen']),f['hit'],f['operation'])
                if f['inspected'] is not None:witness(identity(first),f['inspected'],f['inspection'])
            if not GRID//20<=f['draw']<19*GRID//20 or known[identity(first)]:continue
            sign=int(j==p['proposal'])-int(j==p['mask'])
            if sign:
                terms.append((identity(1-first),sign,panel,i,j,f['hit'] if j==p['selected'] else None,f['operation']))
        fees+=int(p['proposal'] is not None)-int(p['mask'] is not None)
    # In the 'direct' sensitivity analysis, use paid evidence locally only.
    weights=Counter()
    offsets=Counter()
    missing=[]
    ledger=[]
    for k,sign,panel,i,j,local,operation in terms:
        value=known.get(k,local)
        if value is None:
            weights[k]+=sign
            missing.append([panel,i,j,k,sign])
        else:
            offsets[j]+=int(value)*sign
            op=origin.get(k,operation)
            assert isinstance(op,str) and op
            ledger.append(dict(key=k,sign=sign,witness=op,panel=panel,index=i,stream=j,hit=value))
    identified=sum(offsets.values())
    low=identified+sum(min(0,v) for v in weights.values())
    high=identified+sum(max(0,v) for v in weights.values())
    return dict(labels=len(known),terms=len(terms),unknown=len(missing),knownHits=identified,
                range=[(105*t-4*fees)/10 for t in [low,high]],byStream=dict(sorted((str(k),v) for k,v in offsets.items())),
                missing=missing,ledger=ledger)

def audit(rows,links):
    assert links==metadata()
    assert len(rows)==192
    assert [(x['panel'],x['index']) for x in rows]==[(k,i) for k in range(4) for i in range(48,96)]
    return {v:estimate(rows,links,v) for v in ('isolated','direct','all')}

if __name__=='__main__':
    import sys
    from copy import deepcopy
    if not __debug__:raise RuntimeError('assertions required')
    rows=read('logs')
    links=metadata()
    out=audit(rows,links)
    for v,r in out.items():print(v,r['labels'],r['terms'],r['unknown'],r['range'],r['byStream'])
    for field in ('site','snapshot','repo','calibration','tenant','date','metric'):
        broken=deepcopy(links)
        broken[1,48,0,1][field]='foreign'
        try:audit(rows,broken)
        except AssertionError:pass
        else:raise AssertionError('accepted changed '+field)
    broken=deepcopy(links)
    broken[1,48,0,0],broken[1,48,0,1]=broken[1,48,0,1],broken[1,48,0,0]
    try:audit(rows,broken)
    except AssertionError:pass
    else:raise AssertionError('accepted swapped roles')
    if sys.argv[1:]==['--record']:
        with (HERE/'linked.json').open('x',newline='\n') as f:json.dump(out,f,indent=2)
    else:assert not sys.argv[1:] and out==read('linked')

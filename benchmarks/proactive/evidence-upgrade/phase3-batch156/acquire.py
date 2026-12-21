"""Exploratory extension. Pre-index historical bytes separately from the actor.
Only new versions absent from the verified behavior receipts are queryable."""
from collections import Counter
from hashlib import sha256
import json,sys
from links import read,metadata,digest,HERE
from detach import encode

def operation(protocol,revision):
    # Same OperationIdentity tuple as operation-ledger.ts
    return 'op1.'+sha256(encode(['paired',protocol,'archive-config-v1/'+revision])).hexdigest()

def build():
    p=read('jobs')[0]['input']
    raw=read('protocol')
    protocol=read('lineage')['protocol']
    versions={digest([m,None]):m for m in metadata().values()}
    known={x['revision'] for x in p['direct']}
    # Earlier stage has already checked the full behavior log. The comparison
    # charges these reads separately, never treating them as free new labels.
    for q in p['available']:
        entry=json.loads((HERE/'detached'/(q['operation']+'.json')).read_bytes())
        assert entry['revision']==q['revision'] and entry['operation']==q['operation']
        import base64
        hit=json.loads(base64.b64decode(entry['bytes']))['value']<=1000
        p['direct'].append(dict(**q,qualifies=hit))
        known.add(q['revision'])
    p['available']=[]
    count=Counter()
    for term in p['terms']:count[term['revision']]+=term['sign']
    catalog={}
    sources={}
    data={}
    for r,w in count.items():
        if not w or r in known:continue
        m=versions[r]
        op=operation(protocol,r)
        i=m['source']
        site=m['site']
        if i not in sources:
            import runpy
            archive=runpy.run_path(str(HERE/'data.py'))
            spec=raw['sources'][i]
            days=archive['observations'](i,spec,False)
            assert len(days)==104
            sources[i]=(read('source-'+str(i)+'/snapshots'),days)
        snapshots,days=sources[i]
        slot=raw['sources'][i]['sites'].index(site)
        samples=sorted(pair[slot] for _,pair in days[:8])
        den=sum(samples[3:5])
        doc=encode(dict(revision=r,operation=op,raw=snapshots[m['snapshot']]))
        assert len(doc)<1024
        payload=doc.ljust(1024,b' ')
        catalog[op]=dict(revision=r,normalizer=den,sha=sha256(payload).hexdigest())
        data[op]=payload
        p['available'].append(dict(revision=r,operation=op))
    return dict(name='external',input=p),dict(protocol=protocol,entries=catalog),data

def write(record):
    job,inventory,files=build()
    path=HERE/'archive'
    if record:path.mkdir()
    def save(file,payload):
        if record:
            with file.open('xb') as f:f.write(payload)
        else:assert file.read_bytes()==payload
    save(HERE/'query.json',encode(job))
    save(HERE/'inventory.json',encode(inventory))
    for k,v in files.items():save(path/(k+'.json'),v)
    assert {p.name for p in path.iterdir()}=={op+'.json' for op in files}
    print('Exploratory missing versions',len(files))

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('invalid arguments')
    write(bool(sys.argv[1:]))

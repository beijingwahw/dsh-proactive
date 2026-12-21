"""Trusted offline adapter. Only the randomized arm is allowed into the review store."""
from pathlib import Path
from hashlib import sha256
import gzip,json,sys,base64
from links import read,digest,metadata,HERE,GRID

def build():
    refs=metadata()
    rows=read('logs')
    jobs=[]
    receipts={}
    for panel in range(4):
        with gzip.open(HERE/'traces'/f'{panel}-randomized.json.gz') as f:
            native=json.load(f)
        for i in range(48,96):
            r=rows[48*panel+i-48]
            p=r['plan']
            day=native['days'][i]
            assert json.loads(day['admission'])['plan']==p and r['facts']==[w['fact'] for w in day['windows']]
            paid=p['selected']
            if paid is None:continue
            f=r['facts'][paid]
            w=day['windows'][paid]
            first=p['quotes'][paid]['first']
            moved=f['chosen']!=(first^int(f['draw']>=19*GRID//20))
            op=f['operation'] if moved else f['inspection']
            role=f['chosen'] if moved else first
            rev=digest([refs[panel,i,paid,role],None])
            art=json.loads(w['artifacts'][op+'.json'])
            assert art['operationId']==op and art['scope']==f's{role}'
            assert art['decisionId']==f['action' if moved else 'query']
            raw=w['saved']['records'][0]['observation']['files'][art['scope']]
            assert sha256(base64.b64decode(raw,validate=True)).hexdigest()==art['digest']
            if not moved:assert raw==art['bytes']
            assert op not in receipts
            receipts[op]=dict(revision=rev,operation=op,bytes=raw,artifact=art)
    def window(name,sub):
        terms=[]
        direct=[]
        available=[]
        forecast={}
        a=b=0
        for r in sub:
            p=r['plan']
            a+=int(p['retain'] is not None)
            b+=int(p['mask'] is not None)
            for j,f in enumerate(r['facts']):
                def key(role):return digest([refs[r['panel'],r['index'],j,role],None])
                first=p['quotes'][j]['first']
                ref=first^int(f['draw']>=19*GRID//20)
                moved=ref!=f['chosen']
                hit=f['inspected'] if moved else f['hit']
                direct.append(dict(revision=key(ref),operation=f['inspection'] if moved else f['operation'],qualifies=hit))
                if f['inspection']:
                    op=f['operation'] if moved else f['inspection']
                    available.append(dict(revision=receipts[op]['revision'],operation=op))
                if hit or not GRID//20<=f['draw']<19*GRID//20:continue
                sign=int(p['retain']==j)-int(p['mask']==j)
                if not sign:continue
                rev=key(1-first)
                terms.append(dict(event=digest([r['key'],j]),revision=rev,sign=sign))
                q=p['reference'][j]['joint']
                prob=q[1+first]/(q[0]+q[1+first])
                forecast.setdefault(rev,min(1023,max(1,int(prob*1024+.5))))
        forecasts=[dict(revision=k,numerator=v) for k,v in forecast.items()]
        jobs.append(dict(name=name,input=dict(terms=terms,direct=direct,available=available,
                                              retainReads=a,maskReads=b,forecasts=forecasts)))
    window('full',rows)
    for size in (8,1):
        for i in range(48,96,size):
            window(f'days-{i}-{i+size-1}',[r for r in rows if i<=r['index']<i+size])
    for k in range(4):window(f'panel-{k}',[r for r in rows if r['panel']==k])
    return jobs,receipts

def encode(v):return json.dumps(v,separators=(',',':'),sort_keys=True).encode()

def store(jobs,receipts,record):
    folder=HERE/'detached'
    def persist(path,data):
        if record:
            with path.open('xb') as f:f.write(data)
        else:assert path.read_bytes()==data,path
    if record:folder.mkdir()
    digests={}
    for op,entry in receipts.items():
        payload=encode(entry)
        assert len(payload)<1024
        data=payload.ljust(1024,b' ')
        persist(folder/(op+'.json'),data)
        digests[op]=sha256(data).hexdigest()
    assert {p.name for p in folder.iterdir()}=={o+'.json' for o in receipts}
    persist(HERE/'jobs.json',encode(jobs))
    persist(HERE/'vault.json',encode(digests))
    print('Detached',len(receipts),'original verified receipts, fixed 1024 bytes each.',len(jobs),'review problems.')

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('invalid arguments')
    store(*build(),bool(sys.argv[1:]))

"""Decode without using the TypeScript implementation or model outputs.
Match to the fixed task files, original draws and native receipts.
"""
from base64 import b64decode
from collections import Counter
from hashlib import sha256
from pathlib import Path
import json,sys,gzip
here=Path(__file__).resolve().parent
G=1<<48
H=G*19//20
L=G//20
assert H+L==G-1

def parse(raw,reflected):
    assert raw[0]==(82 if reflected else 81)
    assert 449<=len(raw)<=451
    side=int.from_bytes(raw[449:],'little')
    extra=0
    rows=[]
    for i in range(64):
        header=raw[1+i*7]
        assert header<8
        first,picked,hit=header&1,(header>>1)&1,bool(header>>2)
        z=int.from_bytes(raw[2+i*7:8+i*7],'big')
        paid=i%4==0
        same=first==picked
        bit=None
        if paid:
            if same:bit=hit
            elif z==H or (not reflected and z>=H):
                bit=bool((side>>extra)&1)
                extra+=1
            elif reflected:bit=z>H
            else:bit=False
        u=G-1-z if reflected and bit is False else z
        assert same==(u<(H if bit is not False else L))
        rows.append((first,picked,hit,u,bit))
    assert len(raw)==449+(extra+7)//8 and not (side>>extra)
    return rows,extra

def evaluate():
    spec=json.loads((here/'protocol.json').read_bytes())
    cases=json.loads((here/'series.json').read_bytes())['cases']
    assert len(cases)==len({(t['batch'],t['key']) for t in cases})
    index={(x['batch'],x['key']):x for x in cases}
    totals=Counter()
    groups={}
    for batch,mode in spec['arms'].items():
        folder=here.parent/('phase3-batch'+batch)
        manifest=json.loads((folder/'binding.json').read_bytes())
        def read(file):
            raw=(folder/file).read_bytes()
            assert sha256(raw).hexdigest()==manifest[(folder/file).relative_to(here.parents[3]).as_posix()]
            return raw
        group=Counter()
        for c in json.loads(read('inputs.json'))['cases']:
            key=c['key']
            r=index.pop((batch,key))
            t=json.loads(gzip.decompress(read('traces/'+key+'-'+mode+'.json.gz')))
            assert t['key']==key and t['cfg']['mode']==mode and len(t['windows'])==96
            for label in ('identity','reflected'):
                a=r[label]
                raw=b64decode(a['payload'],validate=True)
                rows,n=parse(raw,label=='reflected')
                assert a['bytes']==len(raw) and a['extra']==n
                group[label+'Bits']+=n
                group[label+'Bytes']+=len(raw)
                for i,(first,picked,hit,u,bit) in enumerate(rows,32):
                    w=t['windows'][i]
                    act=json.loads(w['decision'])
                    assert act==w['saved']['records'][0]['decision']
                    assert act['context']['actionRandomization']['numerator']==u==c['draws'][i][1]
                    assert act['chosenModel']=='s'+str(picked)
                    assert w['saved']['config']['scopes'][0]=='s'+str(first)
                    truth=[0<=x<=1000 for x in c['values'][i]]
                    assert truth[picked]==hit
                    y=[None,None]
                    y[picked]=hit
                    if i%4==0:
                        assert bit==truth[first]
                        y[first]=bit
                    else:assert bit is None
                    assert w['result']['labels']==y
            group.update(series=1,windows=64,paid=16)
        totals.update(group)
        groups[batch]=dict(group)
    assert not index
    assert totals['reflectedBits']<totals['identityBits']
    assert totals['reflectedBytes']<totals['identityBytes']
    return dict(retrospective=True,promotion=False,byBatch=groups,totals=dict(totals),
        numeratorCount=G,lowerBound=G-H-L,identityAmbiguous=G-H,reflectedAmbiguous=G-H-L)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    print(result['totals'])
    file=here/'scores.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(file.read_bytes())==result
        for name,digest in json.loads((here/'binding.json').read_bytes()).items():
            raw=(here.parents[3]/name).read_bytes()
            if sha256(raw).hexdigest()!=digest and not name.endswith('.gz'):
                raw=raw.replace(b'\r\n',b'\n')
                if sha256(raw).hexdigest()!=digest:raw=raw.replace(b'\n',b'\r\n')
            assert sha256(raw).hexdigest()==digest,name

"""Post-registration accounting for the side information in the audit draw.
No claim to reduce host reads, native bytes, or total checkpoint size.
"""
from math import comb
from pathlib import Path
from hashlib import shake_256
from collections import Counter
import sys,json,gzip

here=Path(__file__).resolve().parent
grid=2**48
hi=19*grid//20
lo=grid//20
def caps(n):
    # N tail events need N supplementary bits in the worst case. Count
    # integer action-draw tapes using both recurrence and a closed form.
    ways=[1]
    for _ in range(n):
        ways=[hi*x+(grid-hi)*y for x,y in zip(ways+[0],[0]+ways)]
    assert sum(ways)==grid**n
    assert ways==[comb(n,i)*(grid-hi)**i*hi**(n-i) for i in range(n+1)]
    return {str(i):dict(exceed=sum(ways[i+1:])/grid**n,expectedOmissions=sum((k-i)*ways[k] for k in range(i+1,n+1))/grid**n)
        for i in range(n+1)}

def evaluate():
    data=json.loads((here/'inputs.json').read_bytes())
    grades=json.loads((here/'scores.json').read_bytes())
    meta={c['key']:c for c in json.loads((here/'protocol.json').read_bytes())['cases']}
    sim=json.loads((here/'sensitivity.json').read_bytes())
    observed=Counter()
    random=Counter()
    cases=[]
    for c,row in zip(data['cases'],grades['paths'],strict=True):
        key=c['key']
        assert row['key']==key
        with gzip.open(here/'traces'/(key+'-compact.json.gz')) as f:short=json.load(f)
        with gzip.open(here/'traces'/(key+'-full.json.gz')) as f:whole=json.load(f)
        count=0
        for day in range(32,96,4):
            w=short['windows'][day]
            a=json.loads(w['receipt'])
            first=a['memory']['first']
            decision=w['saved']['records'][0]['decision']
            picked=a['roles'].index(decision['chosenModel'])
            u=decision['context']['actionRandomization']['numerator']
            assert u==c['draws'][day][1]
            # Derivation uses only chosen role, verified hit, original
            # role and numerator. No observation/model/response fields.
            support=[]
            for label in [False,True]:
                if picked==first and label!=w['result']['labels'][picked]:continue
                if first^int(u>=(hi if label else lo))==picked:support.append(label)
            assert len(support)==(2 if u>=hi else 1)
            entry=w['result']['write']
            full=whole['windows'][day]['result']
            assert full['labels'][first] in support
            if len(support)==1:
                assert w['result']['labels'][first]==support[0]
                assert entry['kind']==('same' if picked==first else 'decoded')
                assert len(w['result']['sources'])==1
            else:
                count+=1
                assert entry['kind']==('write' if count<=4 else 'omit')
                assert len(w['result']['sources'])==1+int(count<=4)
            observed[entry['kind']]+=1
        if count<=4:assert row['same']
        cases.append(dict(key=key,tail=count,same=row['same']))
    for rep,trial in enumerate(sim['trials']):
        omitted=0
        for c in data['cases']:
            info=meta[c['key']]
            seed=json.dumps([sim['seed'],rep,info['source'],info['repeat']],separators=(',',':'))
            raw=shake_256(seed.encode()).digest(80*6)
            n=sum(int.from_bytes(raw[j:j+6],'big')>=hi for j in range(96,80*6,24))
            random[n]+=1
            omitted+=max(n-4,0)
        assert trial['compact']['over']==omitted
    assert sum(random.values())==len(cases)*64
    bound=caps(16)
    return dict(postHoc=True,condition='independent uniform 48-bit native actions, verified stable files',
        ambiguity=(grid-hi)/grid,expectedTail=16*(grid-hi)/grid,cap=bound,
        observed=observed,registered=cases,replayHistogram={str(k):v for k,v in sorted(random.items())})

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    report=evaluate()
    file=here/'boundary.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and report==json.loads(file.read_bytes())
    print(report['observed'],report['cap']['4'],report['replayHistogram'])

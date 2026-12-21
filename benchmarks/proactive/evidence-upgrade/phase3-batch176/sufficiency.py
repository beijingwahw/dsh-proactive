"""Post hoc robust sufficiency. Stronger than finding a single matching subset."""
from record176 import SOURCE,HERE
from base64 import b64decode
from math import comb
from fractions import Fraction
import gzip,json,struct,sys
sys.path.insert(0,str(SOURCE))
from score175 import read,check


def robust_core(values,n):
    assert len(values)==2**n
    possible=bytearray(int(v!=values[-1]) for v in values)
    for j in range(n):
        bit=1<<j
        for u in range(len(values)):
            if not u&bit:possible[u]|=possible[u|bit]
    chosen=min((u for u,x in enumerate(possible) if not x),key=lambda u:(u.bit_count(),u))
    # Independently propagate failure from larger masks to all submasks.
    unsafe={u for u,v in enumerate(values) if v!=values[-1]}
    for u in range(len(values)-1,-1,-1):
        if u in unsafe:
            for j in range(n):
                if u>>j&1:unsafe.add(u^(1<<j))
    assert all(v==int(i in unsafe) for i,v in enumerate(possible))
    return chosen


def score(r,d):
    n=len(r['days'])
    size=2**n
    actions=struct.unpack(f'<{size}H',b64decode(r['choices']))
    credits=struct.unpack(f'<{size}h',b64decode(r['credits']))
    keep=robust_core(actions,n)
    def decode(u):return [day for j,day in enumerate(r['days']) if u>>j&1]
    # A second proof over every assignment of non-core decisions.
    assert all(actions[u]==actions[-1] for u in range(size) if (u&keep)==keep)
    assert len(d['smallest']['permissions'])<=keep.bit_count()
    assert keep.bit_count()<=len(d['support']['writes'])
    # Only 16 purchase opportunities. Obtain the uniform expectation with
    # exactly k randomly selected permissions, including dates with no extra bit.
    by_size=[0]*(n+1)
    for u,value in enumerate(credits):by_size[u.bit_count()]+=value-credits[0]
    means=[Fraction(sum(x*comb(16-n,k-j) for j,x in enumerate(by_size) if 0<=k-j<=16-n),comb(16,k))
           for k in range(17)]
    flips=[]
    for j,e in enumerate(d['effects']):
        if e['positive'] and e['negative']:
            bit=1<<j
            def witness(sign):
                u=min((x for x in range(size) if not x&bit and sign*(credits[x|bit]-credits[x])>0),
                    key=lambda x:(x.bit_count(),x))
                return dict(other=decode(u),before=credits[u],after=credits[u|bit],
                  changed=[65+2*i for i in range(16) if (actions[u]^actions[u|bit])>>i&1])
            flips.append(dict(day=e['index'],positive=witness(1),negative=witness(-1)))
    return dict(source=r['i'],panel=r['k'],guaranteed=decode(keep),flips=flips),means


def main():
    # The empty mask matches the full vector but both singletons change it.
    assert robust_core([0,1,1,0],2)==3
    assert robust_core([1,1,1,1],2)==0
    with gzip.open(HERE/'coalitions.jsonl.gz') as f:rows=list(map(json.loads,f))
    details=read(HERE/'credit.json')['paths']
    results,means=zip(*(score(r,d) for r,d in zip(rows,details,strict=True)))
    schedule=[sum(items)/10 for items in zip(*means,strict=True)]
    assert schedule[0]==0 and schedule[-1]==Fraction(76,5)
    output=dict(postHoc=True,minimumGuaranteed=sum(len(x['guaranteed']) for x in results),
                uniformNetGain=list(map(float,schedule)),paths=list(results))
    print(output['minimumGuaranteed'],[round(v,4) for v in output['uniformNetGain']])
    print([x for x in results if x['flips']])
    path=HERE/'robust.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(output,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(path),output)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

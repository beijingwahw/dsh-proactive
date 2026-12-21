"""Independent file scoring and exact interactions, using archived revisions only."""
from pathlib import Path
from hashlib import sha256
from math import fsum,comb,isclose,lcm
from collections import Counter
import gzip,sys,json,importlib.util

HERE=Path(__file__).resolve().parent
DESIGN={138:['transfer'],139:['calibrated','transfer','fixed','reserve','adapt']}


def load(folder):
    spec=importlib.util.spec_from_file_location('oracle',folder/'verify.py')
    v=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(v)
    return v


def close(x,y):
    assert type(x) in (int,float) and isclose(x,y,rel_tol=0,abs_tol=1e-10),(x,y)


def check_response(v,c,mode,mask,times,start):
    # Independently drive the Python policy on one interior coalition.
    worlds=v.old.states(False)
    mass=start['weights']
    ref=v.first(start['anchor'])
    assert ref==v.first(v.old.predictor(worlds,mass))
    bank=dict(remaining=4,offers=[])
    state=v.init(mode,mass)
    word=0
    reveal={t for j,t in enumerate(times) if mask>>j&1}
    for t in range(64):
        i=t+32
        q=v.old.predictor(worlds,mass)
        p=v.decision(dict(mode=mode,phase=c['phase'],coins=c['coins']),i,q,v.first(q,ref),ref,bank,state,worlds)
        paid=p['draw'] is not None
        k=p['first']
        y=[0<=x<=1000 for x in c['values'][i]]
        j=k^int(c['draws'][i][1]>=v.GRID*(v.L if paid and not y[k] else v.H))
        word|=j<<t
        labels=[None,None]
        if paid:labels[k]=y[k]
        if not paid or t in reveal:labels[j]=y[j]
        _,mass=v.step(worlds,state,labels)
        if p['counts']:
            bank=dict(remaining=bank['remaining']-int(p['accept'] and not y[j]),
                      offers=(bank['offers']+[p['offer']])[-16:])
        assert bank['remaining']>=0
    return word


def score_actions(row,c,native,masked):
    """Bitwise rescore ALL words. A selected role is one bit, never a self-report."""
    y0=y1=paid=paid_actions=actual=0
    times=[]
    assert len(native)==64 and c['key']==row['key']
    for t,p in enumerate(native):
        bit=1<<t
        y=[int(0<=v<=1000) for v in c['values'][t+32]]
        if t%4==c['phase']:
            k=int(c['coins'][t//4]>=2**47)
            j=k^int(c['draws'][t+32][1] >= (2**48*(1 if not y[k] else 19))//20)
            paid|=bit
            paid_actions|=bit*j
            if j!=k:times.append(t)
            assert p[0:3]==[k,1,j]
        else:
            y0|=bit*y[0]
            y1|=bit*y[1]
            assert p[1]==0
        assert p[3]==y[p[2]]
        actual|=bit*p[2]
    assert paid.bit_count()==16 and row['times']==times
    N=1<<len(times)
    words=[int(s,16) for s in row['actions']]
    assert N==len(words)==len(row['hits']) and words[-1]==actual
    if masked is not None:assert words[0]==sum(p[2]<<t for t,p in enumerate(masked))
    for m,w in enumerate(words):
        assert 0<=w<2**64 and w&paid==paid_actions
        assert type(row['hits'][m]) is int
        assert row['hits'][m]==((w&y1)|(~w&y0)).bit_count()
    return words


def explain(row,words):
    """Möbius inversion. Each interaction is shared equally by its participants."""
    times,hits=row['times'],row['hits']
    n=len(times)
    N=1<<n
    assert N==len(words)==len(hits) and n==len(row['events'])
    coeff=hits[:]
    robust=[w==words[-1] for w in words]
    for j in range(n):
        b=1<<j
        for m in range(N):
            if m&b:
                coeff[m]-=coeff[m-b]
                robust[m-b]&=robust[m]
    assert robust[-1] and hits[0]==coeff[0] and hits[-1]==sum(coeff)
    gain=hits[-1]-hits[0]
    assert row['gain']==gain
    orders=Counter()
    for m,a in enumerate(coeff):
        if m:orders[m.bit_count()]+=a
    close(row['half'],fsum(a/2**k for k,a in orders.items()))
    assert len(row['bySize'])==n+1
    for j in range(n+1):
        close(row['bySize'][j],fsum(a*comb(j,k)/comb(n,k) for k,a in orders.items() if k<=j))
    unit=lcm(*range(1,n+1))
    exact=[]
    flags=Counter(action=0,reward=0,reversal=0,hidden=0,opposite=0,positive=0,negative=0,dropSum=0)
    naive=0
    for j,e in enumerate(row['events']):
        b=1<<j
        diffs=[]
        changes=[]
        marginal=Counter()
        for m in range(N):
            if m&b:
                marginal[m.bit_count()]+=coeff[m]
                continue
            diffs.append(hits[m+b]-hits[m])
            xor=words[m+b]^words[m]
            if xor:changes.append((xor&-xor).bit_length()-1)
        assert e['t']==times[j] and e['first']==min(changes,default=None)
        assert not changes or min(changes)>times[j]
        assert e['changed']==len(changes)
        assert e['positive']==sum(d>0 for d in diffs) and e['negative']==sum(d<0 for d in diffs)
        assert e['pivotal']==e['positive']+e['negative']
        assert (e['low'],e['high'],e['alone'],e['drop'])==(min(diffs),max(diffs),diffs[0],diffs[-1])
        value=sum(a*(unit//k) for k,a in marginal.items())
        exact.append(value)
        close(e['shapley'],value/unit)
        assert len(e['perSize'])==n
        for i,p in enumerate(e['perSize']):
            close(p,fsum(a*comb(i,k-1)/comb(n-1,k-1) for k,a in marginal.items() if k<=i+1))
        flags.update(action=int(bool(changes)),reward=int(any(diffs)),reversal=int(min(diffs)<0<max(diffs)),
            hidden=int(not diffs[-1] and any(diffs)),opposite=int(diffs[-1]*value<0),
            positive=int(value>0),negative=int(value<0),dropSum=diffs[-1])
        if words[N-1-b]!=words[-1]:naive|=b
    assert sum(exact)==gain*unit
    # A minimum retained set whose EVERY superset preserves all full actions.
    # This certifies robustness only for these exogenous revisions and draws.
    least=lambda good:min((i for i in range(N) if good[i]),key=lambda m:(m.bit_count(),m))
    anchor=least(robust)
    minimum=least([w==words[-1] for w in words])
    assert naive&anchor==naive
    assert minimum.bit_count()<=anchor.bit_count()<=flags['action']
    assert all(words[m]==words[-1] for m in range(N) if m&anchor==anchor)
    return dict(key=row['key'],source=row['source'],events=n,paths=N,gain=gain,half=row['half'],
        minimum=minimum.bit_count(),anchor=anchor.bit_count(),retained=anchor,naive=naive.bit_count(),
        naiveChanged=int(words[naive]!=words[-1]),naiveHitDelta=hits[naive]-hits[-1],**flags)



def grade():
    result={}
    for batch,arms in DESIGN.items():
        folder=HERE.parent/f'phase3-batch{batch}'
        v=load(folder)
        cases=v.load()[0]['cases']
        paths=json.loads((folder/'scores.json').read_bytes())['paths']
        for mode in arms:
            entry=json.loads((HERE/f'{batch}-{mode}.json').read_bytes())
            assert (entry['batch'],entry['mode'])==(batch,mode)
            records=[]
            for i,(row,c,p) in enumerate(zip(entry['rows'],cases,paths,strict=True)):
                assert (row['key'],row['source'])==(p['key'],p['source'])
                path=lambda k:p['scores'][k]['path'][32:]
                words=score_actions(row,c,path(mode),path('masked') if batch==138 or mode=='calibrated' else None)
                r=explain(row,words)
                with gzip.open(folder/'traces'/f"{c['key']}-{mode}.json.gz") as f:
                    trace=json.load(f)
                assert trace['cfg']['mode']==mode and trace['key']==c['key']
                # One deterministic alternating mask per path. Includes trivial
                # endpoints if there are fewer than two eligible observations.
                m=(0x5555 if i%2 else 0xAAAA)&(len(words)-1)
                assert check_response(v,c,mode,m,row['times'],trace['checkpoints'][0])==words[m]
                records.append(r)
            summary={k:sum(x[k] for x in records) for k in records[0] if k not in ('key','source','retained')}
            summary.update(series=len(records),logicalNet=10.5*summary['gain'])
            if mode=='calibrated':
                assert summary['action']==summary['reward']==summary['gain']==0
            print(batch,mode,summary,flush=True)
            result[f'{batch}-{mode}']=dict(summary=summary,series=records)
    return result


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=grade()
    path=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
        for name,digest in json.loads((HERE/'binding.json').read_bytes()).items():
            raw=(HERE.parents[3]/name).read_bytes()
            assert sha256(raw).hexdigest()==digest or sha256(raw.replace(b'\r\n',b'\n')).hexdigest()==digest,name

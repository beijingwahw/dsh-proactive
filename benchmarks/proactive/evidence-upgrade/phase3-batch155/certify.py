"""Build the reference-only query and detached set of already saved receipts.
Check interval endpoints by enumerating all compatible unknown labels."""
import sys,json
from collections import Counter
from itertools import product,combinations
from links import metadata,digest,read,GRID,HERE

def split():
    links=metadata()
    terms=[]
    direct=[]
    available=[]
    receipts={}
    a=b=0
    for r in read('logs'):
        p=r['plan']
        a+=int(p['retain'] is not None)
        b+=int(p['mask'] is not None)
        for j,f in enumerate(r['facts']):
            def key(role):return digest([links[r['panel'],r['index'],j,role],None])
            first=p['quotes'][j]['first']
            ref=first^int(f['draw']>=19*GRID//20)
            moved=ref!=f['chosen']
            hit=f['inspected'] if moved else f['hit']
            direct.append(dict(revision=key(ref),operation=f['inspection'] if moved else f['operation'],qualifies=hit))
            if f['inspection']:
                item=dict(revision=key(f['chosen'] if moved else first),operation=f['operation'] if moved else f['inspection'])
                available.append(item)
                receipts[item['operation']]=dict(**item,qualifies=f['hit'] if moved else f['inspected'])
            if not hit and GRID//20<=f['draw']<19*GRID//20:
                sign=int(p['retain']==j)-int(p['mask']==j)
                if sign:terms.append(dict(event=digest([r['key'],j]),revision=key(1-first),sign=sign))
    return dict(terms=terms,direct=direct,available=available,retainReads=a,maskReads=b),receipts

def inspect(path,method,spec,receipts):
    terms=spec['terms']
    count=Counter()
    labels={}
    for w in spec['direct']:
        assert labels.setdefault(w['revision'],w['qualifies'])==w['qualifies']
    for t in terms:count[t['revision']]+=t['sign']
    keys=sorted(set(count)-set(labels))
    assert len(keys)<=18
    fee=4*(spec['retainReads']-spec['maskReads'])
    fixed=sum(count[k]*v for k,v in labels.items())
    possible=[(dict(zip(keys,bits,strict=True)),105*(fixed+sum(count[k]*z for k,z in zip(keys,bits,strict=True)))-fee)
              for bits in product([0,1],repeat=len(keys))]
    order={}
    for v in spec['available']:
        k=v['revision']
        if k in keys and count[k]:order.setdefault(k,v['operation'])
    assert 0<len(path)<=1+len(order)
    priority=list(order)
    if method=='width':priority.sort(key=lambda k:(-abs(count[k]),k))
    for j,status in enumerate(path):
        lo=min(y for x,y in possible)
        hi=max(y for x,y in possible)
        assert status['used']==j and status['lower']==lo/10 and status['upper']==hi/10
        if method=='width':
            # At equal per-receipt prices no subset of the same size can
            # produce a smaller width, for either value of each label.
            gain=max(sum(abs(count[k]) for k in group) for group in combinations(order,j))
            assert (hi-lo)==105*(sum(abs(count[k]) for k in keys)-gain)
        if j<len(path)-1:
            assert lo<=0<=hi and lo!=hi and status['reason']=='review'
            k=priority[j]
            assert status['next']==dict(revision=k,operation=order[k])
            w=receipts[order[k]]
            assert w['revision']==k
            possible=[(x,y) for x,y in possible if x[k]==w['qualifies']]
        else:
            assert status['next'] is None
            reason='positive' if lo>0 else 'negative' if hi<0 else 'equal' if hi==lo else 'missing'
            assert reason==status['reason']
            assert lo/10<=read('results')['paired']<=hi/10
    print(method,'reviewed',len(path)-1,'of',len(order),'nonzero available, compatible bounds',
          [path[-1]['lower'],path[-1]['upper']],'out of',2**len(keys),'initial assignments')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    spec,receipts=split()
    for name,value in [('request',spec),('receipts',receipts)]:
        if sys.argv[1:]==['--record']:
            with (HERE/(name+'.json')).open('x',newline='\n') as f:json.dump(value,f)
        else:assert not sys.argv[1:] and value==read(name)
    if not sys.argv[1:]:
        for method in ['width','arrival']:inspect(read('certificate')[method],method,spec,receipts)

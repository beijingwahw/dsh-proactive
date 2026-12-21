"""Independent audit of shared-baseline option certificates and delayed traces."""
import gzip,json
from pathlib import Path
HERE=Path(__file__).resolve().parent
ARMS=['delay-reconcile','delay-learn','delay-both']
def read(k,m):
    with gzip.open(HERE/'delayed'/'traces'/f'{k}-{m}.json.gz') as f:return json.load(f)
def audit(k,m):
    t=read(k,m);certs=queries=0;first=None
    assert t['cfg']['mode']==m and len(t['days'])==96
    for i,d in enumerate(t['days']):
        req=d['request']
        if not req:continue
        assert req['version']=='deferred-inspection.v1'
        probs=req['probabilities']
        assert probs in ([1],[1,0],[0,1])
        a=req['alternatives']
        if a is None:
            assert req['next'] is None and probs==[1]
            continue
        cert=a['certificate'];certs+=1
        assert set(cert)=={'decision','lowerValue','upperValue','actionStable'}
        lo,hi=cert['lowerValue'],cert['upperValue']
        assert type(lo) in (int,float) and type(hi) in (int,float) and lo<=hi+1e-10
        assert cert['decision'] in ('query-now','wait')
        assert (req['next'] is not None)==(cert['decision']=='query-now')
        if cert['decision']=='wait':assert lo<=1e-10
        assert 0<=a['p']<=1 and a['question']==req['next'] or req['next'] is None
        if req['next']:
            queries+=1
            if first is None:first=i
            assert req['probabilities']==[0,1]
            assert d['witness'] is not None and d['witness']['operation']==req['next']['operation']
        else:
            assert d['witness'] is None
    return certs,queries,first
def main():
    rows=[]
    for k in range(4):
        for m in ARMS:
            rows.append(dict(panel=k,mode=m,certificates=0,queries=0,first=None))
            rows[-1]['certificates'],rows[-1]['queries'],rows[-1]['first']=audit(k,m)
    print(rows)
    assert all(x['queries']<=x['certificates'] for x in rows)
    print('Option certificate semantics, support probabilities and authenticated delayed reads verified.')
if __name__=='__main__':
    main()

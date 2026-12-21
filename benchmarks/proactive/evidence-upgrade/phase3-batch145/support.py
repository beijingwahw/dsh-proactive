"""Four-window logged-policy diagnostics. Fixed context, continuation and cost.
Never use the external file for an alternative outcome. No whole-policy OPE.
"""
import gzip,sys,json
from math import isfinite,fsum
from policy import HERE,native

names=['none','inspect:s0','inspect:s1']
bounds=[[-8.8,33.2],[-9.2,32.8],[-9.2,32.8]]
def law(p):
    if type(p)!=list or len(p)!=3 or any(type(x) not in (int,float) or not isfinite(x) or not 0<=x<=1 for x in p) or fsum(p)!=1:
        raise ValueError('invalid law')
    return p

def audit(rows,key):
    ws=[]
    gaps=[]
    lo=[]
    hi=[]
    missing=0
    for r in rows:
        p=law(r['behavior'])
        q=law(r['targets'][key])
        j=r['choice']
        if type(j)!=int or j not in range(3) or not p[j]:raise ValueError('impossible choice')
        reward=r['returnValue']
        if not bounds[j][0]-1e-10<=reward<=bounds[j][1]+1e-10:raise ValueError('out of bounds')
        missing+=any(x and not y for x,y in zip(q,p))
        w=q[j]/p[j]
        ws.append(w)
        gaps.append((w-1)*reward)
        for k,(low,high) in enumerate(bounds):
            if j==k:low=high=reward
            diff=q[k]-p[k]
            lo.append(min(low*diff,high*diff))
            hi.append(max(low*diff,high*diff))
    if not ws:raise ValueError('empty log')
    n=len(ws)
    weight=fsum(ws)
    squares=fsum(x*x for x in ws)
    ess=weight**2/squares if squares else 0.
    reason='uncovered action' if missing else 'low overlap' if ess<30 or max(ws)>16 else None
    return dict(blocks=n,unsupported=missing,reason=reason,weightSum=weight,sumSquares=squares,maxWeight=max(ws),
        ess=ess,ipsMeanDifference=None if reason else fsum(gaps)/n,
        bounds=[fsum(lo)/n,fsum(hi)/n],fullPolicyIdentified=False)

def collect():
    rows=[]
    scores=json.loads((HERE/'scores.json').read_bytes())
    for r in scores['paths']:
        with gzip.open(HERE/'traces'/(r['key']+'-full.json.gz')) as f:t=json.load(f)
        for i in range(32,96,4):
            receipt=json.loads(t['windows'][i]['receipt'])
            a=receipt['acquisition']
            assert receipt['candidates']==names
            p=law([receipt['probabilities'][k] for k in names])
            j=names.index(receipt['selected'])
            assert j==a['choice'] and p==[v/16 for v in a['parts']]
            assert j==next(k for k in range(3) if a['draw']<2**48*fsum(p[:k+1]))
            gains=[o['net'] for o in a['forecast']['options']]
            best=[k+1 for k,g in enumerate(gains) if g>1e-10 and max(gains)-g<=1e-10] or [0]
            pooled=[float(k in best)/len(best) for k in range(3)]
            hits=0
            decisions=[]
            for offset,w in enumerate(t['windows'][i:i+4]):
                rec=w['saved']['records'][0]
                admitted=json.loads(w['receipt'])
                assert rec['decision']['id']==w['result']['decisionId'] and rec['task']['id']==admitted['id']
                action=json.loads(w['artifacts'][rec['operationId']+'.json'])
                assert action['decisionId']==rec['decision']['id'] and action['scope']==rec['decision']['chosenModel']
                hit=rec['verdict']['goalAchieved']
                assert type(hit)==bool and hit==r['scores']['full']['path'][i+offset][3]
                assert w['result']['attempts']==int(offset==0 and j>0)
                if offset:assert admitted['probabilities']=={'none':1}
                hits+=int(hit)
                decisions.append(rec['decision']['id'])
            rows.append(dict(key=r['key'],start=i,context=receipt,decisions=decisions,behavior=p,choice=j,
                targets=dict(full=p,pooled=pooled,noRead=[1,0,0]),returnValue=(105*hits-88-4*(j>0))/10))
    return dict(rows=rows,estimates={k:audit(rows,k) for k in ['full','pooled','noRead']},
        target='single four-window logical return difference at logged full-policy prefixes',bounds=bounds)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=collect()
    print(out['estimates'])
    file=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',newline='\n') as f:json.dump(out,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        assert json.loads(file.read_bytes())==out
    row=out['rows'][0]
    for bad in [dict(row,behavior=None),dict(row,returnValue=-9.3),dict(row,returnValue=33.3),
                dict(row,choice=-1),dict(row,behavior=[1,1,0])]:
        try:audit([bad],'full')
        except ValueError:continue
        raise AssertionError('accepted invalid OPE data')
    assert audit([row],'full')['ipsMeanDifference'] is None

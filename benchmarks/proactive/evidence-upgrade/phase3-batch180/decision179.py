"""Independent optimal continuation and evidence verifier. No target data."""
from functools import lru_cache
from fractions import Fraction as F
from hashlib import sha256
from base64 import b64decode
from oracle179 import check,sha,signal,transpose,interval,table,DESIGN
import json

VERSION='inspection-audit-tree.v1'

def build(i,inputs,prefix,logs,root):
    ordered,pairs,options=table(i,dict(root,source=i,logger='never'),inputs,DESIGN)
    queries=[q for q,_ in pairs]
    check(root['queries'],queries)
    assert root['ambiguous']==len(queries)<=16
    assert root['states']>0 and root['forecasts']>0
    panels=[]
    prior=[1]*4
    for k in range(4):
        steps=[]
        dates=inputs['dates'][i]
        meta=DESIGN['sources'][inputs['eligible'][i]]
        history=[signal(d['state']['samples'][0]) for d in prefix[k]]
        for j,d in enumerate(logs[k]['days']):
            rev=sha(['paired',inputs['protocol'],meta['hash'],dates[:8],dates[72+j],'valid-config-change.v1'])
            a=json.loads(d['admission'])['plan']['action']
            assert a in (0,1)
            steps.append(dict(revision=rev,binding=d['w']['binding'],action=a,fact=d['w']['fact']))
        panels.append(dict(order=k%2,history=history,days=steps))
    for j in range(64):
        matches=[z for z in range(4) if all(p['history'][j]&(1<<transpose(z,k)) for k,p in enumerate(panels))]
        assert matches
        if len(matches)==1:prior[matches[0]]+=1
    probs=[]
    for q in queries:
        a,b=options[q['day']-64]
        probs.append(F(prior[b],prior[a]+prior[b]))
    return ordered,pairs,prior,probs,sha(panels)

def solve(ordered,pairs,prior,policy,depth,active,known):
    # Exact rational Bellman arithmetic, a separate subset representation
    # and a sorted array of completions. Keys do not store large bitsets.
    count=len(active)
    epsilon=F(1,10**9)
    @lru_cache(None)
    def search(yes,no):
        used=yes|no
        bits=known
        for j in range(count):
            if used>>j&1:
                mask=pairs[active[j]][1]
                bits&=mask if yes>>j&1 else ~mask
        l,h=interval(ordered,bits)
        if l>=0 or h<=0 or used.bit_count()>=depth:
            return l,h,None,F(max(0,l,-h)),[],[]
        best=None
        reward=F(0)
        children=[]
        menu=[]
        for j,x in enumerate(active):
            if used>>j&1:continue
            low=search(yes,no|(1<<j))
            high=search(yes|(1<<j),no)
            def loss(v):
                a,b=v[:2]
                return F(-a*b,b-a) if a<0<b else F(0)
            if policy=='width':score=-max(b-a for a,b,*_ in (low,high))
            elif policy=='regret':score=-max(loss(low),loss(high))
            elif policy=='oldest':score=-j
            elif policy=='latest':score=j
            else:
                p=prior[x]
                score=(1-p)*low[3]+p*high[3]-4
            menu.append(dict(index=j,value=float(score)))
            if (best is None and policy in ('width','regret','oldest','latest')) or score>reward+epsilon:
                reward=score
                best=j
                children=[dict(lower=v[0],upper=v[1],next=v[2],value=float(v[3])) for v in (low,high)]
        return l,h,best,reward,menu,children
    result=search(0,0)
    search.cache_clear()
    return result

def score_audit(ctx,mode,r,log):
    ordered,pairs,prior,probs,scope=ctx
    check(r['frequencies'],prior)
    assert r['scope']==scope
    if mode=='flat':probs=[F(1,2)]*len(pairs)
    head=sha([VERSION,scope,mode,prior])
    known=(1<<len(ordered))-1
    active=list(range(len(pairs)))
    observed=[]
    for remaining in range(4,-1,-1):
        depth=0 if mode=='zero' else remaining if mode in ('tree','flat') else min(1,remaining)
        lo,hi,j,value,menu,children=solve(ordered,pairs,probs,mode,depth,active,known)
        expected=dict(version=VERSION,scope=scope,policy=mode,head=head,remaining=remaining,depth=depth,
            queries=[pairs[k][0] for k in active],probabilities=[float(probs[k]) for k in active],
            lower=lo,upper=hi,next=j,value=float(value),menu=menu,conditional=children,
            behavior=[int(k==j) for k in range(len(active))]+[int(j is None)])
        step=r['stop'] if j is None else r['log'][4-remaining]
        check(step['plan'],expected)
        key=sha(step['plan'])
        assert step['decision']==key
        if j is None:
            assert set(step)=={'decision','plan'}
            break
        assert set(step)=={'decision','plan','result'}
        x=active.pop(j)
        q,mask=pairs[x]
        # Only after verifying the exact menu and choice, release one answer.
        w=log['days'][q['day']-64]['w']
        payload=b64decode(w['saved']['records'][0]['observation']['files']['s'+str(q['site'])],validate=True)
        v=json.loads(payload)
        assert set(v)=={'schema','unit','revision','value'} and v['schema']=='config.v1'
        assert v['revision']==1 and v['unit']=='ms' and type(v['value'])==int
        hit=0<=v['value']<=1000
        binding=sha([key,w['binding'],q['revision'],q['site'],sha256(payload).hexdigest()])
        result=dict(**q,hit=hit,decision=key,binding=binding)
        check(step['result'],result)
        observed.append((float(probs[x])-int(hit))**2)
        head=sha([head,key,result])
        known&=mask if hit else ~mask
    assert len(r['log'])==len(observed)==4-remaining and r['spent']==4*len(observed)
    assert r['choice']==('support' if lo>r['spent'] else 'never')
    assert r['certificate']==('support' if lo>0 else 'never' if hi<0 else 'tie' if lo==hi==0 else 'unidentified')
    return dict(lo=lo/10,hi=hi/10,choice=r['choice'],sign=r['certificate'],reads=len(observed),
                brierSum=sum(observed),initial=(r['log'] or [r['stop']])[0]['plan']['value']/10)

"""Post-hoc intervention on memory only, on the fixed exogenous replay.
Switch future paid-only feedback off in reverse chronological order. The
telescoping sum is order-dependent. This uses verifier outcomes offline.
"""
from math import fsum
import json,sys
from verify import HERE,load,states,plan,HI,LO,S


def condition(worlds,prior,y):
    indexes=[k for k in range(4) if all(b is None or b==bool(k&(2-j)) for j,b in enumerate(y))]
    mass=[w*fsum(row[k] for k in indexes) for w,row in zip(prior,worlds)]
    normal=fsum(mass)
    return [(23*w/normal+1/len(mass))/24 for w in mass]


def analyze(c,logs,mode,mask):
    worlds=states(False)
    y=[[0<=v<=1000 for v in x] for x in c['values']]
    cfg={'series':'replay'}
    anchors=[]
    def simulate(start,state,include,record=False):
        mass,offers,spent=state
        out=[]
        for i in range(start,96):
            if i%4==0:spent=0
            if record:anchors.append((mass,offers,spent))
            a=plan(mode,cfg,i,worlds,mass,offers,spent,None)
            buy=a['enable']
            u=S.index(a['ordered'][0])
            ref=int(c['draws'][i][1]>=HI)^u
            cut=LO if buy and not y[i][u] else HI
            j=int(c['draws'][i][1]>=cut)^u
            extra=buy and u!=j
            row=[u,int(buy),j,int(y[i][j]),int(y[i][j])-int(y[i][ref]),int(extra)]
            out.append(row)
            observed=[None,None]
            observed[j]=y[i][j]
            if extra and include(i):observed[u]=y[i][u]
            mass=condition(worlds,mass,observed)
            offers=(offers+[a['gross']])[-16:]
            spent+=int(buy)
        return out
    def value(path,start):
        rows=path[max(32,start):]
        return sum(r[3] for r in rows),sum(r[1] for r in rows)
    base=simulate(0,([1/len(worlds)]*len(worlds),[],0),lambda i:True,True)
    assert base==logs[mode]['path']
    controls=logs[mask]['path']
    assert simulate(0,anchors[0],lambda i:False)==controls
    def effect(full,other,i):
        assert full[:i+1]==other[:i+1]
        a,b=value(full,i+1)
        c,d=value(other,i+1)
        later=[k for k in range(max(i+1,32),96) if full[k][2]!=other[k][2]]
        changed=[k for k in later if full[k][3]!=other[k][3]]
        return dict(hits=a-c,reads=b-d,net=10.5*(a-c)-.4*(b-d),
            changedActions=later,changedGoals=changed,
            purchaseChanges=[k for k in range(max(i+1,32),96) if full[k][1]!=other[k][1]])
    current=base
    entries=[]
    for i in range(95,-1,-1):
        if not base[i][5]:continue
        # Every earlier branch remains identical, including the choice made at i.
        one=base[:i]+simulate(i,anchors[i],lambda k:k!=i)
        cumulative=base[:i]+simulate(i,anchors[i],lambda k:False)
        assert current[:i+1]==base[:i+1]
        entries.append(dict(index=i,phase='train' if i<32 else 'eval',
            pair=''.join(str(int(y[i][j])) for j in [base[i][0],base[i][2]]),
            isolated=effect(base,one,i),ordered=effect(current,cumulative,i)))
        current=cumulative
    assert current==controls
    for k in ['hits','reads']:
        assert sum(r['ordered'][k] for r in entries)==logs[mode]['eval'][k]-logs[mask]['eval'][k]
    return entries


def summary(entries):
    def describe(name):
        rows=[r[name] for r in entries]
        return dict(positive=sum(r['hits']>0 for r in rows),negative=sum(r['hits']<0 for r in rows),
            same=sum(r['hits']==0 for r in rows),anyChoice=sum(bool(r['changedActions']) for r in rows),
            anyGoal=sum(bool(r['changedGoals']) for r in rows),anyTiming=sum(bool(r['purchaseChanges']) for r in rows),
            sumHits=sum(r['hits'] for r in rows),sumCredits=round(fsum(r['net'] for r in rows),8))
    return dict(n=len(entries),isolated=describe('isolated'),ordered=describe('ordered'))


def run():
    inputs,cfg=load()
    logs=json.loads((HERE/'scores.json').read_bytes())
    out={}
    for mode,mask in [('active','masked'),('paced','pacedMask')]:
        rows=[]
        for c,log in zip(inputs['cases'],logs['paths'],strict=True):
            assert c['key']==log['key']
            for r in analyze(c,log['scores'],mode,mask):
                rows.append(dict(key=c['key'],source=log['source'],order=log['order'],**r))
        groups={k:{str(v):summary([r for r in rows if r[k]==v]) for v in sorted(set(r[k] for r in rows))}
                for k in ['source','order','phase','pair']}
        out[mode]=dict(total=summary(rows),groups=groups,events=rows)
        print(mode,out[mode]['total'],flush=True)
    return dict(postHoc=True,usesFullOutcomes=True,order='last-to-first',metered=False,results=out)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    f=HERE/'diagnosis.json'
    if sys.argv[1:]==['--record']:
        with f.open('x',encoding='utf8',newline='\n') as g:json.dump(result,g,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(f.read_bytes())==result

"""Independent solver from observed task times, without runtime state.
Chain likelihoods use integer matrix powers. Only the final decision statistics
are converted to floats. The two current goals may have any coupling.
"""
from fractions import Fraction as F
from functools import lru_cache

G = 2**48
CUT = (G*19//20, G//20)
RULES = dict(safe='temporal-safe.v1', passive='temporal-safe.v1', masked='temporal-safe.v1',
             product='temporal-product.v1', pooled='temporal-pooled.v1', dynamic='temporal-dynamic.v1')
S = ('s0','s1')

@lru_cache(None)
def transition(j, distance):
    # Apply each two-state transition repeatedly instead of using eigenvalues.
    agree = F(1)
    for _ in range(distance):
        agree = (j*agree+(16-j)*(1-agree))/16
    return agree

@lru_cache(32000)
def evidence(events):
    if not events:
        return F(1),F(1),F(1),F(1),None
    last=events[-1]
    keep,flip,_,peak,first=evidence(events[:-1])
    if len(events)>1:
        delta = last[0]-events[-2][0]
        same = last[1]==events[-2][1]
        a,b = (transition(j,delta) for j in (15,1))
        keep *= a if same else 1-a
        flip *= b if same else 1-b
    else:
        keep=flip=F(1,2)
    n=len(events)
    w=sum(y for _,y in events)
    best=F(w**w*(n-w)**(n-w),n**n)
    e=(keep+flip)/2/best
    return keep,flip,e,max(peak,e),first if first is not None or e<20 else last[0]

@lru_cache(42000)
def model(events,t,mode):
    a,b,e,peak,first=evidence(events)
    w=sum(y for _,y in events)
    base=F(1+w,2+len(events))
    if events:
        last,y=events[-1]
        same=(a*transition(15,t-last)+b*transition(1,t-last))/(a+b)
        alt=same if y else 1-same
    else:
        alt=F(1,2)
    use=mode=='dynamic' or mode!='pooled' and first is not None
    return dict(n=len(events),wins=w,lastTick=events[-1][0] if events else None,
        lastLabel=events[-1][1] if events else None,stayLikelihood=float(a),flipLikelihood=float(b),
        e=float(e),peak=float(peak),first=first,pooled=float(base),temporal=float(alt),active=use,
        forecast=float(alt if use else base))

def best(p):
    return int(p[1]>p[0]+1e-12)

def law(j):
    x=CUT[j]/G
    return (x,1-x)

def describe(hist,t,arm,ids):
    mode=arm if arm in ('pooled','dynamic') else 'gated'
    models=[dict(model(tuple(v),t,mode)) for v in hist]
    p=[z['forecast'] for z in models]
    return dict(version='markov-evidence.v1',tick=t,threshold=20,mode=mode,
                arms=models,sources=ids,preferred=S[best(p)]),p

def plan(hist,t,arm,h,probs):
    mode=arm if arm in ('pooled','dynamic') else 'gated'
    def after(which,bits):
        return [model(tuple(hist[i])+(((t,bits[i]),) if i in which else ()),t+1,mode)['forecast'] for i in (0,1)]
    x,y=probs
    actions=law(best(probs))
    # Integrate the successor-policy difference over both actions and both
    # labels. Both policies are valued under the same full-information law.
    def table(c):
        return [1-x-y+c,y-c,x-c,c]
    joint=[table(z) for z in (max(0,x+y-1),min(x,y),x*y)]
    net=[]
    for target in (0,1):
        gains=[]
        for idx in range(4):
            bits=divmod(idx,2)
            total=0.
            for j,weight in enumerate(actions):
                if target==j or h==1: continue
                full=after((target,j),bits)
                informed=law(best(full))
                blind=law(best(after((j,),bits)))
                total+=weight*sum((a-b)*p for a,b,p in zip(informed,blind,full))
            gains.append(total)
        net.append([10.5*sum(a*b for a,b in zip(gains,cells))-.4 for cells in joint])
    price=[v[2] if arm=='product' else min(v[:2]) for v in net]
    choice=best(price)
    keys=['none','inspect:s0','inspect:s1']
    selected=keys[choice+1 if price[choice]>1e-12 else 0]
    plan=dict(version=RULES[arm],remainingTasks=h,horizon=min(2,h),currentActionLocked=True,
              consumer='action-only-feedback.v1' if arm=='masked' else 'verified-pair.v1',
              terminal=h==1,netByScope=net,returnBoundClaimed=False)
    return selected,plan,dict(zip(keys,[0.]+price)),sum(a*b for a,b in zip(actions,probs))


"""A synthetic experiment in which a live probe cannot replace a historical answer.
Enumerate the two latent components, state transitions and both integer draws.
"""
from fractions import Fraction as F
from itertools import product
from pathlib import Path
import sys,json
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'phase3-batch173'))
from counter import H,L,utility,bit

def fixture():
    z,o,t,b=[[F(int(i==j)) for i in range(4)] for j in range(4)]
    q=F(1,2)
    chains=[[o,[q,q,0,0],o,b],[t,o,b,[q,0,q,0]]]
    prior=dict(cells=[t,t],chains=chains,hazard=0,corpus='a'*64)
    history=[dict(role=0,hit=True,disclosed=False),dict(role=1,hit=True,disclosed=None)]
    # After the 10 start, observing bit 1 true rules out both iid
    # components and leaves the Markov chains equiprobable at 01 or 11.
    joint=[[[kernel[1+2*k][x]*kernel[x][y]/2 for y in range(4)] for x in range(4)]
           for k,kernel in enumerate(chains)]
    combined=[[a+b for a,b in zip(x,y)] for x,y in zip(*joint)]
    live=max(utility(combined,a) for a in [2,3])
    direct=max(utility(combined,a) for a in [0,1])
    archive=sum(max(utility(m,a) for a in [0,1]) for m in joint)-F(2,5)
    def closing(f):
        # Optimize over a complete contingent closing menu. Full state
        # is unavailable, so group paths by chosen role and observed hit.
        groups={}
        for x,y in product(range(4),repeat=2):
            if not combined[x][y]:continue
            for r,p in [(f,H),(1-f,1-H)]:
                event=(r,bit(x,r))
                v=groups.setdefault(event,[0]*4)
                for a in range(4):
                    z=a%2
                    cut=L if a>=2 and not bit(y,z) else H
                    success=cut*bit(y,z)+(1-cut)*bit(y,1-z)
                    v[a]+=p*combined[x][y]*(105*(bit(x,r)+success)-44-4*int(a>=2))/10
        return sum(max(v) for v in groups.values())
    reserve=max(map(closing,[0,1]))
    assert archive>max(direct,live,reserve)+2
    return dict(prior=prior,history=history,expected=dict(archive=archive,direct=direct,live=live,reserve=reserve),
                worlds=[dict(answer=bool(k),x=x,y=y,p=p) for k,m in enumerate(joint)
                        for x,row in enumerate(m) for y,p in enumerate(row) if p],
                bins=[dict(draw=0,p=L),dict(draw=int(L*2**48),p=H-L),dict(draw=int(H*2**48),p=1-H)])

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    print(json.dumps(fixture(),default=float))

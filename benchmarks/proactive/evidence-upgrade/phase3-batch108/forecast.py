"""Independent finite-horizon oracle using joint change observations, then action feedback."""
from functools import lru_cache
from itertools import product

KEEP = 0.9170040432046712
GRID = 2**48


def probability(m):
    return m[1]+m[3]+m[5]


def advance(m, label):
    if label is not None:
        den = m[label]+m[2+label]+m[4+label]
        m = tuple(x/den if j%2 == label else 0. for j,x in enumerate(m))
    yes, no = probability(m), m[0]+m[2]+m[4]
    out = []
    for i,p in enumerate((63/64,1/64,.5)):
        # Match the registered binary64 order at action ties. Cross-check
        # the marginal transition against the full Markov matrix.
        a = m[2*i]*KEEP + no*(1-KEEP)/3
        b = m[2*i+1]*KEEP + yes*(1-KEEP)/3
        out.extend([a*p+b*(1-p),b*p+a*(1-p)])
    for j,x in enumerate(out):
        same = (63/64,1/64,.5)[j//2]
        exact = sum(y*((1-KEEP)/3+KEEP*(i//2==j//2))*(same if i%2==j%2 else 1-same) for i,y in enumerate(m))
        assert abs(x-exact)<1e-12
    return tuple(out)


def law(x,y):
    def net(p):
        return 10*p-.2-.1-1-.4-.5*(1-p)
    p0 = (1 if net(y)>net(x) else 19)*GRID//20/GRID
    return p0,1-p0


def forecast(masses, histories, current_law, horizon):
    assert 0 <= horizon <= 4

    @lru_cache(None)
    def state(i, path):
        if not path:
            m, w = tuple(masses[i]),tuple(histories[i][-32:])
        else:
            last, w, *_ = state(i,path[:-1])
            code = path[-1]
            m = advance(last, None if code < 2 else code-2)
            w = (w+(int(code>0),))[-32:]
        change, ok = (1+sum(w))/(2+len(w)), probability(m)
        return m,w,change,ok,change*ok

    @lru_cache(None)
    def continuation(a,b):
        _,_,px,x,g0 = state(0,a)
        _,_,py,y,g1 = state(1,b)
        weights = law(g0,g1)
        expected = weights[0]*g0+weights[1]*g1
        if len(a) == horizon:
            return (expected,)
        later = [0.]*(horizon-len(a))
        for left,right in product((0,1),repeat=2):
            both = (px if left else 1-px)*(py if right else 1-py)
            for action,weight in enumerate(weights):
                branches = [(0,1.)]
                if (left,right)[action]:
                    p = (x,y)[action]
                    branches = [(2,1-p),(3,p)]
                for code,frequency in branches:
                    tail = continuation(a+(code if action==0 else left,),b+(code if action==1 else right,))
                    for j,value in enumerate(tail):
                        later[j] += both*weight*frequency*value
        return (expected,*later)

    result = []
    for target in (0,1):
        # By total expectation, the blind policy sees the mixture of
        # both outcomes. Its future observations still update its beliefs.
        _,_,pc,pa,_ = state(target,())
        _,_,other,prob,_ = state(1-target,())
        values = [0.]*horizon
        if horizon:
            for action_code,p in ((0,1-other),(2,other*(1-prob)),(3,other*prob)):
                def branch(code):
                    return continuation((code,),(action_code,)) if not target else continuation((action_code,),(code,))
                unseen,fail,success = [branch(code) for code in (1,2,3)]
                for k in range(horizon):
                    values[k] += current_law[1-target]*pc*p*((1-pa)*fail[k]+pa*success[k]-unseen[k])
        result.append(values)
    continuation.cache_clear()
    state.cache_clear()
    return result


def fixture(path):
    masses = [(1/6,)*6]*2
    for ch in path:
        code = 'abcd'.index(ch)
        masses = [advance(m, code%2 if code//2==i else None) for i,m in enumerate(masses)]
    change = (1+len(path))/(2+len(path))
    policy = law(*(probability(m)*change for m in masses))
    return forecast(masses,[[1]*len(path)]*2,policy,4)

"""Independent finite experiment. Identical current forecast, different optimal date."""
from fractions import Fraction as F
from itertools import product
import json

GRID=2**48
HIGH=F(19*GRID//20,GRID)
LOW=F(GRID//20,GRID)


def bit(z,k):return bool(z & (2>>k))


def outcomes(a,z):
    f=a%2
    for u,p in [(0,LOW),(LOW,HIGH-LOW),(HIGH,1-HIGH)]:
        r=f^int(u>=(LOW if a>=2 and not bit(z,f) else HIGH))
        msg=('pair',z) if a>=2 and r!=f else ('single',r,bit(z,r))
        yield p,(105*bit(z,r)-22-4*(a>=2))/F(10),msg


def solve(joints):
    # Direct integration over states, draws and feasible second actions.
    n=len(joints)
    actions=[a for a in product(range(4),repeat=n) if sum(i>=2 for i in a)<=1]
    values={}
    for a in actions:
        after=actions if max(a)<2 else list(product(range(2),repeat=n))
        total=F()
        laws=[]
        for k,table in zip(a,joints):
            sums={}
            for z,t in product(range(4),repeat=2):
                for p,r,m in outcomes(k,z):
                    mass=p*table[z][t]
                    total+=mass*r
                    util=sums.setdefault(m,[F()]*4)
                    for b in range(4):
                        util[b]+=mass*sum(q*v for q,v,_ in outcomes(b,t))
            laws.append(sums)
        # The example is deliberately one stream.
        assert len(laws)==1
        future=sum(max(x[b[0]] for b in after) for x in laws[0].values())
        values[str(a[0])]=[float(total),float(future)]
    return values


def examples():
    q=[F(1,4)]*4
    for next_day in ([97,1,1,1],[1,49,49,1],None):
        table=[[p*F(x,100) for x in next_day] for p in q] if next_day else [
            [p*F(97 if z==t else 1,100) for t in range(4)] for z,p in enumerate(q)]
        yield dict(table=[list(map(float,r)) for r in table],payoff=solve([table]))


if __name__=='__main__':
    rows=list(examples())
    def margin(row):
        u=list(map(sum,row['payoff'].values()))
        return max(u[2:])-max(u[:2])
    assert margin(rows[0])>1 and margin(rows[1])<-1
    print(json.dumps(rows))

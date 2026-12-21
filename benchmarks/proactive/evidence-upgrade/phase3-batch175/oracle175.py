"""Independent moment integration. Expand the unknown rows of column evidence.
Every calculation through normalization uses integer coefficients."""
from math import comb,prod,fsum
from functools import lru_cache
from fractions import Fraction
from itertools import product

@lru_cache(None)
def moment(alpha,n):
    return prod(range(alpha,alpha+2*n,2))


def signal(s):
    return sum(1<<z for z in range(4) if bool(z&(2>>s['role']))==s['hit'] and
               (s['disclosed'] is None or bool(z&(1<<s['role']))==s['disclosed']))


def counts(seq):
    return tuple(seq.count(i) for i in (1,2,4,8,3,12,5,10))


@lru_cache(8192)
def posterior(c,smooth):
    n=sum(c)
    a,b,left,right=c[4:]
    likelihood=[Fraction() for _ in range(16)]
    sums=[Fraction() for _ in range(4)]
    for mask in range(1,16):
        if smooth and mask!=15:continue
        size=mask.bit_count()
        start=[(mask>>z)&1 for z in range(4)]
        if any(x and not y for x,y in zip(c,start)):continue
        alpha=[x+2*y for x,y in zip(start,c)]
        normal=moment(size,n)*(1 if smooth else 4*comb(4,size))
        fixed=prod(moment(x,y) for x,y in zip(start,c))
        mass=0
        row=[[Fraction(),Fraction()],[Fraction(),Fraction()]]
        # Accumulate contributions with a common within-row denominator.
        grouped={}
        for i in range(left+1):
            p=comb(left,i)*moment(alpha[0],i)*moment(alpha[2],left-i)
            if not p:continue
            for j in range(right+1):
                weight=p*comb(right,j)*moment(alpha[1],j)*moment(alpha[3],right-j)
                if not weight:continue
                x,y,z,t=alpha[0]+2*i,alpha[1]+2*j,alpha[2]+2*(left-i),alpha[3]+2*(right-j)
                weight*=moment(x+y,a)*moment(z+t,b)
                if not weight:continue
                mass+=weight
                entry=grouped.setdefault((x+y,z+t),[0]*4)
                for r,v in enumerate((x,y,z,t)):entry[r]+=weight*v
        for (low,high),values in grouped.items():
            for k,den,extra in ((0,low,a),(1,high,b)):
                if den:
                    for slot in (0,1):
                        row[k][slot]+=Fraction(values[2*k+slot]*(den+2*extra),den)
        likelihood[mask]=Fraction(mass*fixed,normal)
        for k in range(4):sums[k]+=row[k//2][k%2]*fixed/(normal*(size+2*n))
    evidence=sum(likelihood)
    assert evidence>0 and sum(sums)==evidence
    return dict(law=[float(x/evidence) for x in sums],support=[float(x/evidence) for x in likelihood],
                evidence=float(evidence))


if __name__=='__main__':
    from counter import cases
    for x in cases():
        v=posterior(counts(x['seq']),x['smooth'])
        for name in ('law','support'):assert v[name]==list(map(float,x[name]))
        assert v['evidence']==float(x['evidence'])
    print('Independent exact incomplete-count calculation verified.')

"""Search for short harmful and productive continuations without the TS policy."""
from game import *
def path(h,mode,bits):
    m=(project(initial),)*2
    for y in (0,1,1):m=update(m,0,y)
    r=update(m,0,0)
    rich=tuple(advance(a,k) for k,a in enumerate(m))
    ws={(r,1)}
    out=[]; gains=[]; b=int(mode!='passive')
    for i,z in enumerate(bits):
        ct=counts(4+i);a=pref(r,ct);j=pref(rich,ct)
        if mode in ['ref','passive']:j=a
        if mode=='guard':
            safe=allowed(frozenset(ws),ct,h-i)
            if j not in safe:j,=safe
            ws=branch(ws,ct,None,j)[((1,1),z[j])]
        out.append((j,z[j]))
        b+=z[j]-z[a]
        gains.append(b)
        rich=update(rich,j,z[j]);r=update(r,a,z[a])
    return out,gains
def search():
    for h in (4,3):
        for mode,sign in [('free',-1),('guard',1)]:
            for bits in product(list(product((0,1),repeat=2)),repeat=h):
                out,gains=path(h,mode,bits)
                if (sign==-1 and gains[-1]<0) or (sign==1 and gains[-1]>1 and out[0][0]==1):
                    print(h,bits,[(k,*path(h,k,bits)) for k in ('guard','free','passive')]);break
if __name__=='__main__':search()

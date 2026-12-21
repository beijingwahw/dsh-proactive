"""Post-hoc, fixed archives. Distinguish what the new action teaches from
the contribution of retaining an additional verified label on top of it."""
from confirm import HERE,read,simulate,tape,posterior,distribution,rank,subset,UNIFORM,HI,LO,check
from math import fsum
import json,sys

def event(m,k,c,i,d,rule):
    offer=i>=32 and i%4==0
    paid=False
    if offer:
        q=distribution(m)
        k=rank(q)
        paid=(HI-LO)*105*q[k+1]>4*2**48
    paid_bit=c['values'][i][k]<=1000 if paid else None
    ref=k^int(d>=HI)
    a=k^int(d>=(LO if paid_bit is False else HI))
    hit=int(c['values'][i][a]<=1000)
    if rule=='guard' and ref!=a:
        assert paid_bit is False
        mask=subset(ref,0)
    else:
        mask=subset(a,hit)
        if rule=='full' and paid:mask&=subset(k,paid_bit)
    next_m=posterior(m,mask)
    return next_m,rank(distribution(next_m)) if offer else k,(k,a,hit,int(paid)),mask

def suffix(c,i,m,k,draw,rule):
    path=[]
    for u in range(i+1,96):
        m,k,row,_=event(m,k,c,u,draw[u],rule)
        path.append(row)
    return path

def contrast(c,meta,first,base):
    order,draw,_=tape(meta,-1)
    m=UNIFORM
    k=0
    rows=[]
    for i,d in enumerate(draw):
        m0=m
        u=order[i] if i<32 else k
        m,k,row,mask=event(m0,u,c,i,d,first)
        if i<32 or i%4:continue
        b,v,other,old_mask=event(m0,u,c,i,d,base)
        assert row==other
        if mask==old_mask:continue
        treated=suffix(c,i,m,k,draw,base)
        control=suffix(c,i,b,v,draw,base)
        hits=[x[2]-y[2] for x,y in zip(treated,control,strict=True)]
        reads=sum(x[3]-y[3] for x,y in zip(treated,control,strict=True))
        def exact(rank):
            # Privileged fixed-file check only. Marginalize over the next
            # three independent action draws, with no later observations.
            return fsum((HI*int(pair[rank]<=1000)+(2**48-HI)*int(pair[1-rank]<=1000))/2**48
                        for pair in c['values'][i+1:i+4])
        rows.append(dict(key=c['key'],source=meta['source'],index=i,action=row[1],paidRole=row[0],hit=row[2],
            mask=mask,baseMask=old_mask,rank=k,baseRank=v,exactThree=exact(k)-exact(v),three=sum(hits[:3]),
            tail=sum(hits[3:]),later=sum(x for j,x in enumerate(hits,i+1) if j%4),reads=reads,
            logical=(105*sum(hits)-4*reads)/10))
    a,b=[simulate(c,r,tape(meta,-1)) for r in (first,base)]
    for key in ('later','logical','reads'):
        assert abs(fsum(r[key] for r in rows)-a[key]+b[key])<1e-8
    return rows

def assess(data,spec,controls):
    meta={x['key']:x for x in spec['cases']}
    result={}
    for first,base in [('actual','guard'),('full','actual'),('full','guard')]:
        rows=[r for c in data['cases'] for r in contrast(c,meta[c['key']],first,base)]
        sums={k:fsum(x[k] for x in rows) for k in ('three','exactThree','tail','later','reads','logical')}
        if controls:
            def delta(path,metric):return round(fsum(x[first][metric]-x[base][metric] for x in path.values()),8)
            for k in ('logical','later','reads'):check(sums[k],float(delta(controls['fixed'],k)))
            for metric in ('logical','later'):
                v=[delta(x,metric) for x in controls['rows']]
                sums[metric+'Redraw']=dict(mean=fsum(v)/64,wins=sum(x>0 for x in v),losses=sum(x<0 for x in v))
        sums['differentLabels']=len(rows)
        sums['differentRanks']=sum(x['rank']!=x['baseRank'] for x in rows)
        result[first+'-'+base]=dict(summary=sums,events=rows)
    for k in ('logical','later','reads'):
        assert abs(result['actual-guard']['summary'][k]+result['full-actual']['summary'][k]
                   -result['full-guard']['summary'][k])<1e-8
    return result

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    out={str(n):assess(read(prefix+'inputs'),read(prefix+'protocol'),read('controls') if n==150 else None)
         for n,prefix in [(149,'../phase3-batch149/'),(150,'')]}
    for k,r in out.items():
        for name,v in r.items():print(k,name,v['summary'])
    if sys.argv[1:]==['--record']:
        with (HERE/'attribution.json').open('x',newline='\n') as f:json.dump(out,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[1:]
        check(read('attribution'),out)

from score import HERE,read,load,emit,check,js,start,plan,advance,old,HI,LO
from math import fsum
from urllib.parse import urlsplit
import re,json,hashlib
def hosts(raw):
    values=re.findall(r'(?m)^url: (.+)$',raw)
    return {h.lower().rstrip('.') for url in values if (h:=urlsplit(url.strip()).hostname)}

def overlap(data):
    training=json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes())
    prior_hosts=set()
    for item in training:
        folder=HERE.parent/('phase3-batch'+str(item['batch']))
        name=str(item['index'])
        raw=json.loads((folder/('source-'+name)/'snapshots.json').read_bytes())
        meta=json.loads((folder/('meta-'+name+'.json')).read_bytes())
        for date,*_ in item['archive']:
            for site in meta['spec']['sites']:
                rev=max((stamp,h) for stamp,h in meta['index'][site] if stamp[:10]==date)[1]
                prior_hosts.update(hosts(raw[rev+'/history/'+site+'.yml']))
    def targets(files):
        values=[hosts(x) for x in files.values()]
        return set().union(*values),sum(not v for v in values)
    previous=set()
    for p in (p for i in range(145,154) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json')):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}



fields=['hits','last','reads','lateReads','logical','late','base']
def totals(rows,modes):
    return {m:{k:round(fsum(r[m][k] for r in rows),6) for k in fields} for m in modes}

def regenerate(cases,mode,rep,meta):
    states=start(len(cases))
    raw=None if rep<0 else [hashlib.shake_256(js(['inspection-allocation.v1',meta[c['key']]['source'],meta[c['key']]['repeat'],rep]).encode()).digest(608) for c in cases]
    hits=last=reads=lateReads=base=0
    for i in range(96):
        order=[(c['swaps'][i] if raw is None else raw[k][i]%2) if i<32 else 0 for k,c in enumerate(cases)]
        a=plan(states,mode,i,order,reads)
        facts=[]
        for j,c in enumerate(cases):
            d=c['draws'][i][1] if raw is None else int.from_bytes(raw[j][32+i*6:38+i*6],'big')
            first=a['quotes'][j]['first']
            v=[x<=1000 for x in c['values'][i]]
            ref=first^int(d>=HI)
            k=first^int(d>=(LO if a['selected']==j and not v[first] else HI))
            if i>=32:
                hits+=v[k]
                base+=v[ref]
                if i>=64:last+=v[k]
            facts.append(dict(role=ref,hit=v[ref],disclosed=v[k] if ref!=k else None))
        if a['selected'] is not None:
            reads+=1
            if i>=64:lateReads+=1
        states=advance(states,mode,i,facts)
    n=len(cases)
    return dict(hits=hits,reads=reads,last=last,lateReads=lateReads,base=base,
        logical=(105*hits-4*reads-22*64*n)/10,late=(105*last-4*lateReads-22*32*n)/10)

def trial(data,spec,graded):
    red=read('redraw')
    modes=spec['arms']
    meta={x['key']:x for x in spec['cases']}
    assert len(red['fixed'])==4 and len(red['rows'])==16
    for panel,row in enumerate(red['fixed']):
        assert set(row)==set(modes)
        for m,x in row.items():
            check(x,{k:graded['panels'][panel][m][k] for k in fields+['path']})
    draws=[]
    for rep,rows in enumerate(red['rows']):
        assert len(rows)==4
        for k,x in enumerate(rows):
            assert set(x)==set(modes)
            for j,m in enumerate(modes):
                v=x[m]
                n=len(data['eligible'])
                assert 0<=v['last']<=32*n and 0<=v['hits']-v['last']<=32*n
                assert 0<=v['lateReads']<=32 and 0<=v['reads']-v['lateReads']<=32
                assert 0<=v['hits']-v['base']<=v['reads']
                check(v['logical'],(105*v['hits']-4*v['reads']-22*64*n)/10)
                check(v['late'],(105*v['last']-4*v['lateReads']-22*32*n)/10)
                if k==(rep+j)%4:check(v,regenerate(data['cases'][k::4],m,rep,meta))
        draws.append(totals(rows,modes))
    return draws

def contrast(pooled,draws,left,right):
    delta={k:round(pooled[left][k]-pooled[right][k],6) for k in fields+['net','lateNet','rescues','brier']}
    for k in ['logical','late','hits','last']:
        v=[round(x[left][k]-x[right][k],6) for x in draws]
        delta[k+'Redraw']=dict(mean=fsum(v)/16,wins=sum(t>0 for t in v),losses=sum(t<0 for t in v),min=min(v),max=max(v))
    return delta

def compare(panels,left,right):
    # Same-draw comparison of two policies that freeze identical direct rankings.
    # The comparison concerns location and timing of paid inspections only.
    changes=wins=losses=equal=0
    rows=[]
    byIndex={}
    for k,p in enumerate(panels):
        out=[]
        for i,(a,b) in enumerate(zip(p[left]['audit'],p[right]['audit'],strict=True),32):
            assert a[1:3]==b[1:3]
            if a[0]==b[0]:continue
            changes+=1
            def payoff(row):return 0 if row[0] is None else 10.5*row[1][row[0]]-.4
            value=round(payoff(a)-payoff(b),6)
            wins+=int(value>0)
            losses+=int(value<0)
            equal+=int(value==0)
            for row,sign in [(a,1),(b,-1)]:
                if row[0] is not None:
                    ix=str(row[0])
                    byIndex[ix]=round(byIndex.get(ix,0)+sign*payoff(row),6)
            out.append(dict(panel=k,index=i,left=a[0],right=b[0],delta=value))
        check(fsum(x['delta'] for x in out),float(p[left]['logical']-p[right]['logical']))
        rows.extend(out)
    return dict(changes=changes,wins=wins,losses=losses,equal=equal,byIndex=byIndex,items=rows)

def grade():
    data,spec,digest=load()
    scored=read('scores')
    assert scored['protocol']==data['protocol'] and scored['inputs']==digest
    modes=data['arms']
    draws=trial(data,spec,scored)
    pooled=scored['pooled']
    contrasts={m:contrast(pooled,draws,'full',m) for m in modes[1:]}
    contrasts['retention']=contrast(pooled,draws,'retain','erase')
    panels=scored['panels']
    changes={m:compare(panels,'full',m) for m in ['blind','myopic','marginal','round','free']}
    changes['retention']=compare(panels,'retain','erase')
    scope=overlap(data)
    owners=sorted({spec['sources'][i]['repo'].split('/')[0].lower() for i in data['eligible']})
    gates={'owners':len(owners)>=5}
    for m in ['blind','myopic','marginal','frozen','round','static','reset','shuffle','free']:
        for k in ['logical','net','late']:gates[m+'.'+k]=contrasts[m][k]>0
    for k in ['late','lateNet']:gates['retention.'+k]=contrasts['retention'][k]>0
    for m in ['blind','myopic','marginal','frozen','free','retention']:
        for k in ['logicalRedraw','lateRedraw']:gates[m+'.'+k]=contrasts[m][k]['mean']>0
        gates[m+'.majority']=contrasts[m]['logicalRedraw']['wins']>8
    archives=read('archive')
    assert [x['batch'] for x in archives]==list(range(145,154))
    oldRows=[r for x in archives for r in x['panels']]
    total=totals(oldRows,modes)
    print('failed', [k for k,v in gates.items() if not v])
    for k,v in contrasts.items():print(k,v['logical'],v['late'],v['logicalRedraw']['mean'],v['logicalRedraw']['wins'],v['lateRedraw']['mean'])
    return dict(passed=all(gates.values()),promotion=False,gates=gates,scope=scope,owners=owners,
        contrasts=contrasts,changes=changes,historical=total,redraw=draws)

if __name__=='__main__':emit('results',grade())

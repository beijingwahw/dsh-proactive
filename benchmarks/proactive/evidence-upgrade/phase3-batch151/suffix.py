"""Local controlled writes. Compare two identical prefixes and hold the
continuation policy fixed. The sum telescopes to the whole-series difference."""
from audit import read,emit,plan,consume,start,seed,old,check,trace
from math import fsum

def block(c,start_at,initial,mode):
    state={**initial,'weights':seed(mode)}
    rows=[]
    for i in range(start_at,start_at+4):
        d=c['draws'][i][1]
        a=plan(state,i,0,mode)
        first=a['first']
        extra=c['values'][i][first] if a['choice'] else None
        role=first^int(d>=(old.LO if extra is not None and extra>1000 else old.HI))
        value=c['values'][i][role]
        state,x=consume(state,a,role,value,extra,d,0)
        rows.append([a['choice'],first,role,int(value<=1000)])
    return state,rows

def tail(c,i,state,mode):
    out=[]
    for n in range(i,96,4):
        state,rows=block(c,n,state,mode)
        out.extend(rows)
    return out

def events(c,series):
    w=trace(c['key'],'adaptive')['windows']
    scores=series['scores']
    initial=start('adaptive')
    for i in range(32):
        a=plan(initial,i,c['swaps'][i],'adaptive')
        d=c['draws'][i][1]
        role=a['first']^int(d>=old.HI)
        initial,_=consume(initial,a,role,c['values'][i][role],None,d,0)
    rows=[]
    for i in range(32,96,4):
        next_state,active=block(c,i,initial,'adaptive')
        check(w[i+3]['result']['state']['mass'],next_state['bank'][0])
        assert active==[row[:4] for row in scores['adaptive']['path'][i:i+4]]
        state=w[i]['result']['state']
        end=w[i+3]['result']['state']
        if state['testRole'] is not None:
            record=dict(key=c['key'],source=series['source'],index=i,operation=w[i]['result']['fact']['operation'],
                digest=w[i]['binding'],inferred=state['inferred'],symbol=state['routes'][3],
                support=end['support'],posterior=end['posterior'],contrasts={})
            for mode in ('actual','selection','binary','full','equal'):
                counter,base=block(c,i,initial,mode)
                assert base[0]==active[0]
                treated=active+tail(c,i+4,next_state,mode)
                control=base+tail(c,i+4,counter,mode)
                v=[a[3]-b[3] for a,b in zip(treated,control,strict=True)]
                reads=sum(int(a[0]>0)-int(b[0]>0) for a,b in zip(treated,control,strict=True))
                changed=[n for n,(a,b) in enumerate(zip(treated,control,strict=True),i) if a[2]!=b[2]]
                item=dict(three=sum(v[1:4]),tail=sum(v[4:]),later=sum(s for j,s in enumerate(v) if j%4),
                    firstChange=changed[0] if changed else None,changed=len(changed),reads=reads,
                    logical=(105*sum(v)-4*reads)/10)
                if mode=='equal':
                    assert item['three']==0
                    if not end['support']:assert item['changed']==0
                record['contrasts'][mode]=item
            rows.append(record)
        initial=next_state
    for mode in ('actual','selection','binary','full','equal'):
        for metric in ('later','reads','logical'):
            x=fsum(r['contrasts'][mode][metric] for r in rows)
            check(x,float(scores['adaptive'][metric]-scores[mode][metric]))
    return rows

def grade():
    scores=read('scores')
    rows=[]
    for c,r in zip(read('inputs')['cases'],scores['series'],strict=True):
        assert c['key']==r['key']
        rows.extend(events(c,r))
    assert len(rows)==scores['pooled']['adaptive']['distinct']
    def group(items):
        out={}
        for mode in ('actual','selection','binary','full','equal'):
            xs=[r['contrasts'][mode] for r in items]
            out[mode]=dict(n=len(xs),changes=sum(x['changed']>0 for x in xs),
                immediateRankImpact=sum(x['firstChange'] is not None and x['firstChange']<r['index']+4
                                        for x,r in zip(xs,items,strict=True)),
                positive=sum(x['later']>0 for x in xs),negative=sum(x['later']<0 for x in xs),
                **{k:fsum(x[k] for x in xs) for k in ('later','logical','reads','three','tail')})
        return out
    return dict(summary=group(rows),validated=group([r for r in rows if r['support']]),
        unsupported=group([r for r in rows if not r['support']]),
        deducible=group([r for r in rows if r['inferred'] is not None]),
        novelBit=group([r for r in rows if r['inferred'] is None]),events=rows)
if __name__=='__main__':
    result=grade()
    print(result['summary'])
    emit('suffix',result)

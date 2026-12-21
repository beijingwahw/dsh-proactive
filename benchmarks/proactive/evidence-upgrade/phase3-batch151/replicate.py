"""Retrospective only. Reuse all eligible repositories and original random
numbers from the six most recent compatible 96-window archives."""
from audit import read,old,check,plan,start,consume,emit,b,HERE
from math import fsum

modes=['adaptive','actual','selection','binary','full','equal','free','frozen','static']
def series(c,mode):
    state=start(mode)
    later=hits=distinct=tests=eligible=0
    path=[]
    for i,(_,d) in enumerate(c['draws']):
        a=plan(state,i,c['swaps'][i] if i<32 else 0,mode)
        u=a['first']
        v=c['values'][i][u] if a['choice'] else None
        role=u^int(d>=(old.LO if v is not None and v>1000 else old.HI))
        selected=c['values'][i][role]
        state,x=consume(state,a,role,selected,v,d,0)
        if i>=32:
            path.append(role)
            hits+=int(selected<=1000)
            later+=int(i%4!=0 and selected<=1000)
            if v is not None and role!=u:distinct+=1
            if x['committed'] and x['testRole'] is not None and x['support']:eligible+=1
            tests+=int(x['likelihood'] is not None)
    return dict(hits=hits,later=later,reads=state['spent'],logical=(105*hits-4*state['spent']-64*22)/10,
                distinct=distinct,validated=eligible,tests=tests,path=path)

def grade():
    training={s['repo'].lower() for s in read('../phase3-batch139/corpus')}
    repos=set()
    groups=[]
    for n in range(145,151):
        prefix='../phase3-batch'+str(n)+'/'
        d=read(prefix+'inputs')
        p=read(prefix+'protocol')
        meta={x['key']:x for x in p['cases']}
        builder=b.module('previous'+str(n),HERE/prefix/'data.py')
        assert builder.materialize()==d
        for s in d['eligible']:
            repo=p['sources'][s]['repo'].lower()
            assert repo not in training|repos
            repos.add(repo)
            cs=[c for c in d['cases'] if meta[c['key']]['source']==s]
            assert len(cs)==4 and all(len(c['values'])==len(c['draws'])==96 for c in cs)
            rows=[{m:series(c,m) for m in modes} for c in cs]
            def agg(m):
                return {k:round(fsum(row[m][k] for row in rows),6) for k in rows[0][m] if k!='path'}
            changes={m:sum(x!=y for row in rows for x,y in zip(row[m]['path'],row['adaptive']['path'],strict=True))
                    for m in modes[1:]}
            groups.append(dict(batch=n,source=s,repo=repo,scores={m:agg(m) for m in modes},changes=changes))
    def contrast(left,right):
        def compare(metric):
            diff=[round(g['scores'][left][metric]-g['scores'][right][metric],6) for g in groups]
            return dict(total=round(fsum(diff),6),positive=sum(v>0 for v in diff),negative=sum(v<0 for v in diff),
                zero=sum(v==0 for v in diff),worstOmission=round(fsum(diff)-max(diff),6))
        return {k:compare(k) for k in ('later','logical','hits','reads')}
    pairs=[('adaptive',m) for m in modes[1:]]+[('selection','actual'),('binary','selection'),('full','binary')]
    return dict(postHoc=True,repositories=len(repos),series=4*len(repos),sources=groups,
        contrasts={a+'-'+b:contrast(a,b) for a,b in pairs},
        differentActions={m:sum(g['changes'][m] for g in groups) for m in modes[1:]})

if __name__=='__main__':
    out=grade()
    for k,r in out['contrasts'].items():print(k,r['later'],r['logical']['total'])
    emit('replication',out)

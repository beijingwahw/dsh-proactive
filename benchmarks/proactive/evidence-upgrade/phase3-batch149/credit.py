"""Intervene only at one boundary, then run the same execution-only policy.
These are fixed archive interventions, never log-only IPS. The telescoping
sum of suffix contributions must match the two native series exactly."""
import json
from math import fsum
from reference import check,load,read,old
from score import verify,trace
from oracle import posterior,distribution,rank,subset

def fork(c,start,m,query):
    rows=[]
    first=rank(distribution(m)) if not query else query-1
    for i in range(start,96):
        if i%4==0 and i>start:first=rank(distribution(m))
        pair=[int(x<=1000) for x in c['values'][i]]
        read=bool(query and i==start)
        k=first^int(c['draws'][i][1]>=(old.LO if read and not pair[first] else old.HI))
        mask=subset(k,pair[k])&(subset(first,pair[first]) if read else 15)
        rows.append([first,k,pair[k]])
        m=posterior(m,mask)
        if i%4==0:first=rank(distribution(m))
    return rows

def events(c,series):
    records=trace(c['key'],'active')['windows']
    path=series['scores']['active']['path']
    out=[]
    for i in range(32,96,4):
        w=records[i]
        a=json.loads(w['receipt'])
        y=a['choice']
        before=records[i-1]['result']['state']
        branches=[fork(c,i,before['mass'],j) for j in range(3)]
        if i==32:assert branches[0]==[s[1:4] for s in series['scores']['free']['path'][i:]]
        assert branches[y][:4]==[s[1:4] for s in path[i:i+4]]
        def score(rows,j):
            now=rows[0][2]
            later=sum(x[2] for x in rows[1:4])
            tail=sum(x[2] for x in rows[4:])
            return dict(now=now,later=later,tail=tail,tailLater=sum(x[2] for k,x in enumerate(rows) if k>=4 and k%4),net=(105*(now+later)-88-4*int(j>0))/10,
                        rank=rows[1][0],hits=now+later+tail)
        v=[score(x,j) for j,x in enumerate(branches)]
        check(v[y]['net'],float(10.5*sum(x[3] for x in path[i:i+4])-8.8-.4*int(y>0)))
        first=a['plan']['best']+1
        second=3-first
        actual=v[first]['net']-v[second]['net']
        forecasts=a['plan']['options']
        predicted=forecasts[first]['net']-forecasts[second]['net']
        assert predicted>=-1e-10
        diff=[v[y][k]-v[0][k] for k in ['now','later','tail']]
        out.append(dict(key=c['key'],source=series['source'],repeat=series['repeat'],i=i,
            decision=w['result']['fact']['query'],binding=w['binding'],receipt=w['receipt'],before=before,
            branches=v,choice=y,observed=v[y]['net'],now=diff[0],later=diff[1],tail=diff[2],tailLater=v[y]['tailLater']-v[0]['tailLater'],
            suffix=10.5*sum(diff)-.4*int(y>0),direction=dict(predicted=predicted,actual=actual,
            later=v[first]['later']-v[second]['later'],rankChanges=v[first]['rank']!=v[second]['rank'],
            suffix=v[first]['hits']-v[second]['hits'],tie=a['plan']['tie'])))
    check(fsum(x['suffix'] for x in out),float(series['scores']['active']['logical']-series['scores']['free']['logical']))
    assert sum(x['later']+x['tailLater'] for x in out)==series['scores']['active']['later']-series['scores']['free']['later']
    return out

def grade():
    data,spec,digest=load()
    scores=read('scores')
    assert scores['inputs']==digest
    allrows=[]
    for c,s in zip(data['cases'],scores['series'],strict=True):
        assert s['key']==c['key']
        allrows+=events(c,s)
    selected=[x['direction'] for x in allrows if not x['direction']['tie']]
    def mse(x):
        return fsum((v['predicted']*x-v['actual'])**2 for v in selected)/len(selected) if selected else None
    direction=dict(n=len(selected),predicted=fsum(x['predicted'] for x in selected),
        actual=fsum(x['actual'] for x in selected),later=sum(x['later'] for x in selected),
        changes=sum(x['rankChanges'] for x in selected),wins=sum(x['later']>0 for x in selected),
        losses=sum(x['later']<0 for x in selected),mse=mse(1),zero=mse(0))
    def summary(rows):
        return dict(n=len(rows),reads=sum(x['choice']!=0 for x in rows),
            **{k:fsum(x[k] for x in rows) for k in ['now','later','tail','tailLater','suffix']})
    return dict(unit='conditional branch on fixed files and draws',rows=allrows,direction=direction,
        summary=summary(allrows),sources={str(i):summary([x for x in allrows if x['source']==i]) for i in data['eligible']})

if __name__=='__main__':
    out=grade()
    print(out['summary'],out['direction'])
    verify('credit',out)

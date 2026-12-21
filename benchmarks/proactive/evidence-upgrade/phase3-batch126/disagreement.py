"""Post hoc attribution on fixed exogenous inputs. Hold actual histories
fixed. Integrate only the current action draw, never unobserved histories.
"""
import json,sys
from verify import HERE,HI,GRID,load


def diagnose(c,scores):
    arms=['blend','blind','anchor','track','passive','noProbe']
    rows=[]
    for i in range(32,96):
        y=[int(0<=x<=1000) for x in c['values'][i]]
        records={mode:scores[mode]['path'][i] for mode in arms}
        if i%4==0:
            assert all(records[mode]==records['blend'] for mode in ['blind','anchor','track'])
            continue
        for mode,row in records.items():
            u,paid,chosen,hit,rescue,extra=row
            assert not paid and not rescue and not extra and hit==y[chosen]
            assert chosen==u^(c['draws'][i][1]>=HI)
        a=records['blend']
        for b in arms[1:]:
            r=records[b]
            if a[0]==r[0]:continue
            advantage=y[a[0]]-y[r[0]]
            actual=a[3]-r[3]
            assert actual==advantage*(1-2*int(c['draws'][i][1]>=HI))
            rows.append(dict(index=i,reference=b,order=a[0],other=r[0],truth=y,delta=actual,
                expectedNumerator=(2*HI-GRID)*advantage,tail=c['draws'][i][1]>=HI))
    return rows


def summarize(data):
    out={}
    for key in ['blind','anchor','track','noProbe','passive']:
        rows=[z for d in data for z in d['events'] if z['reference']==key]
        y=sum(r['delta'] for r in rows)
        out[key]=dict(switches=len(rows),won=sum(r['delta']>0 for r in rows),lost=sum(r['delta']<0 for r in rows),
            observed=y,conditional=sum(r['expectedNumerator'] for r in rows)/GRID,
            tails=sum(r['tail'] for r in rows))
    return out


def run():
    raw,registered=load()
    s=json.loads((HERE/'scores.json').read_bytes())
    out=[]
    meta={z['key']:z['source'] for z in registered['cases']}
    for c,z in zip(raw['cases'],s['paths'],strict=True):
        assert c['key']==z['key'] and meta[c['key']]==z['source']
        events=diagnose(c,z['scores'])
        out.append(dict(key=c['key'],source=z['source'],events=events))
        for k,v in summarize(out[-1:]).items():
            assert v['observed']==z['effects'][k]['later']
            assert v['switches']==z['effects'][k]['changed']
    total=summarize(out)
    assert abs(total['anchor']['conditional']-s['pooled']['switches']['allow']['expectedDelta'])<1e-10
    print(total)
    return dict(postHoc=True,onlyCurrentDraw=True,unpaidOnly=True,grid=GRID,pooled=total,
        sources={str(i):summarize([d for d in out if d['source']==i]) for i in raw['eligible']},paths=out)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'disagreement.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result

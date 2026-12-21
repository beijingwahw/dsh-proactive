"""Post-hoc fixed-history comparisons, with truth used by the grader only."""
from timing_oracle import (HERE,SOURCE,CASES,read,check,initial,update,table,fsum,UTILITY,
                           optimize,myopic,outcome,reserve,TOL,DESIGN,FIXED)
from itertools import product
import sys,json


def bit(c,i):return 2*int(c['values'][i][0]<=1000)+int(c['values'][i][1]<=1000)


def compare(a,b):
    changed=chosen=won=lost=0
    for x,y in zip(a,b,strict=True):
        left,right=(json.loads(d['admission'])['actions'] for d in [x,y])
        changed+=sum(u!=v for u,v in zip(left,right,strict=True))
        for u,v in zip(x['windows'],y['windows'],strict=True):
            p,q=(w['saved']['records'][0] for w in (u,v))
            chosen+=p['decision']['chosenModel']!=q['decision']['chosenModel']
            won+=p['verdict']['goalAchieved']>q['verdict']['goalAchieved']
            lost+=p['verdict']['goalAchieved']<q['verdict']['goalAchieved']
    return dict(plansChanged=changed,chosenChanged=chosen,won=won,lost=lost)


def fork(k,days,pre):
    cases=CASES[k::4]
    states=[initial('temporal') for _ in cases]
    for d in pre:states=[update('temporal',m,s) for m,s in zip(states,d['state']['samples'],strict=True)]
    results=[]
    for i in range(64,96,2):
        tabs=[table('temporal',m) for m in states]
        deferred,wait=reserve(tabs)
        u=[[optimize(t,a) for a in range(4)] for t in tabs]
        gains=[max(v[2:])-max(v[:2]) for v in u]
        now=[int(v[1]>v[0]+TOL) for v in u]
        if max(gains)>TOL:
            j=next(j for j,x in enumerate(gains) if x>=max(gains)-TOL)
            now[j]=2+int(u[j][3]>u[j][2]+TOL)
        advantage=deferred-fsum(v[a] for a,v in zip(now,u,strict=True))
        def step(day,actions):
            pairs=[outcome(bit(c,day),a,c['draws'][day][1]) for c,a in zip(cases,actions,strict=True)]
            actual=sum(v for _,_,v in pairs)
            integrated=fsum(UTILITY[a][bit(c,day)] for c,a in zip(cases,actions,strict=True))
            return actual,integrated,[s for _,s,_ in pairs]
        def simulate(opening,can_read):
            a,x,s=step(i,opening)
            mass=[update('temporal',m,g) for m,g in zip(states,s,strict=True)]
            closing=myopic([table('temporal',m) for m in mass],can_read,(i+1-32)%5)
            b,y,t=step(i+1,closing)
            if can_read:
                for j,act in enumerate([opening,closing]):
                    d=days[i-64+j]
                    check(json.loads(d['admission'])['actions'],act)
                    check([w['sample'] for w in d['windows']],[s,t][j])
            return a,b,x+y,[update('temporal',m,g) for m,g in zip(mass,t,strict=True)]
        a,b,x,_=simulate(now,False)
        c,d,y,states=simulate(wait,True)
        results.append(dict(panel=k,index=i,predicted=advantage,preferWait=advantage>TOL,
            opening=(c-a)/10,closing=(d-b)/10,total=(c-a+d-b)/10,conditional=y-x))
    return results


def main():
    comparisons=[]
    blocks=[]
    for k in range(4):
        def days(m):return read(HERE/f'native/{k}-{m}.json.gz')['days']
        wait=days('wait')
        comparisons.append({m:compare(wait,days(m)) for m in FIXED['modes']+['opening','flex','never']})
        blocks+=fork(k,wait,read(SOURCE/f'traces/{k}-random.json.gz')['days'][:64])
    def group(items):
        return dict(n=len(items),wins=sum(r['total']>0 for r in items),losses=sum(r['total']<0 for r in items),
                    **{k:fsum(r[k] for r in items) for k in ('predicted','opening','closing','total','conditional')})
    summary={m:{k:sum(row[m][k] for row in comparisons) for k in v} for m,v in comparisons[0].items()}
    grouped={name:group([r for r in blocks if f is None or r['preferWait']==f])
             for name,f in [('all',None),('chooseWait',True),('chooseOpening',False)]}
    output=dict(postHoc=True,comparison='wait-minus-opening',reference='wait histories',
                pathChanges=summary,byPanel=comparisons,contrast=grouped,blocks=blocks)
    print(summary['wait-masked'],grouped)
    p=HERE/'attribution.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',newline='\n') as f:json.dump(output,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(p.read_bytes()),output)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

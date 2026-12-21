"""Post-hoc interventions on planning and memory. Fixed exogenous histories.
No measurements from these paths are used in a native score."""
from types import SimpleNamespace
import json,runpy
from math import fsum
from corpus import HERE,read
from transition_oracle import HI,LO,UTILITY,check,table,update,solve,initial
scorer=SimpleNamespace(**runpy.run_path(str(HERE/'score.py')))


def prefix(trace):
    current=[initial('temporal') for _ in range(7)]
    for day in trace['days'][:64]:
        current=[update('temporal',m,s) for m,s in zip(current,day['state']['samples'],strict=True)]
    return current


def run(cases,models,lookahead,anticipate,write,native):
    used=False
    total=direct=reads=visible=late=0
    integrated=0.
    for i in range(64,96):
        matrices=[table('temporal',m) for m in models]
        menu=solve(matrices,2 if lookahead and not i%2 else 1,not used,anticipate,(i-32)%len(models))
        if native:
            plan=json.loads(native['days'][i]['admission'])['plan']
            check(plan['window'],menu)
        move=menu['candidates'][menu['chosen']]
        paid=move['selected'] is not None
        assert not (used and paid)
        used=paid and not i%2
        reads+=int(paid)
        samples=[]
        for j,(case,a) in enumerate(zip(cases,move['actions'],strict=True)):
            first=a%2
            z=[v<=1000 for v in case['values'][i]]
            draw=case['draws'][i][1]
            role=first^int(draw>=HI)
            chosen=first^int(draw>=(LO if a>=2 and not z[first] else HI))
            inspected=z[first] if a>=2 else None
            other=z[1-role] if a>=2 and chosen!=first else None
            sample=dict(role=role,hit=z[role],disclosed=other)
            if native:
                fact=native['days'][i]['windows'][j]['fact']
                assert (chosen,z[chosen],inspected)==(fact['chosen'],fact['hit'],fact['inspected'])
                assert sample==native['days'][i]['state']['samples'][j]
            visible+=int(other is not None)
            if not write:sample['disclosed']=None
            samples.append(sample)
            direct+=z[role]
            total+=z[chosen]
            if i>=80:late+=z[chosen]
            integrated+=UTILITY[a][2*int(z[0])+int(z[1])]
        models=[update('temporal',m,s) for m,s in zip(models,samples,strict=True)]
    return dict(hits=total,late=late,base=direct,rescues=total-direct,reads=reads,visible=visible,
        logical=(105*total-22*32*len(cases)-4*reads)/10,integrated=round(integrated,8))


def main():
    data=read(HERE/'inputs.json')
    cells={'both':(True,True,True,'temporal'),'planOnly':(True,True,False,None),
           'writeOnly':(True,False,True,None),'neither':(True,False,False,'masked'),
           'myopicWrite':(False,True,True,'myopic'),'myopicDirect':(False,False,False,None)}
    panels=[]
    for k in range(4):
        models=prefix(scorer.trace(k,'temporal'))
        cases=data['cases'][k::4]
        panel={}
        for label,(forward,plan,write,mode) in cells.items():
            panel[label]=run(cases,models,forward,plan,write,scorer.trace(k,mode) if mode else None)
        panels.append(panel)
    totals={key:{f:round(fsum(p[key][f] for p in panels),8) for f in panels[0][key]} for key in cells}
    for k,v in totals.items():print(k,v)
    contrasts={name:[round(p[a]['logical']-p[b]['logical'],8) for p in panels] for name,a,b in [
        ('writingWithPlanning','both','planOnly'),('writingWithoutPlanning','writeOnly','neither'),
        ('planningWithWriting','both','writeOnly'),('planningWithoutWriting','planOnly','neither'),
        ('myopicWriting','myopicWrite','myopicDirect')]}
    print(contrasts)
    scorer.emit('factorial',dict(postHoc=True,native=False,metered=False,promotion=False,panels=panels,
        totals=totals,paired=contrasts))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

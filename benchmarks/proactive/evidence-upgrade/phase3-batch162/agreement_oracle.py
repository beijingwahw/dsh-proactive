from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch161'))
from joint_oracle import compute,sampler,solve,start,base,sha,check,HI,LO,GRID
from grade import shuffle

def plan(states,mode,i,orders,spent,coin):
    n = len(states)
    phase = 'train' if i<32 else 'collect' if i<48 else 'test'
    offset = (i-32)%n if i>=32 else 0
    masses = [s['direct' if phase=='test' and mode=='blind' else 'allocation'] for s in states]
    joint = collection = design = selected = comparison = None
    write = i<48
    if phase=='test':
        horizon = 1 if mode in ('myopic','hold','frozen','static','reset') or i==95 else 2
        joint = solve(masses, horizon, mode not in ('hold','frozen','static','reset','single','blind'), offset)
        chosen = joint['candidates'][joint['chosen']]
        if mode in ('agree','disagree','shadow','joint','shuffle'):
            rival=solve(masses,horizon,False,offset)
            alt=rival['candidates'][rival['chosen']]
            comparison=dict(chosen=rival['chosen'],value=alt['value'])
            agree=chosen['actions']==alt['actions']
            write=mode=='joint' or (mode in ('agree','shuffle') and agree) or (mode=='disagree' and not agree)
        if mode=='myopic':write=True
        first = [a%2 for a in chosen['actions']]
        selected = chosen['selected']
    else:
        ref = [base.forecast(base.cells,s['direct']) for s in states]
        first = orders if i<32 else [int(q[1]>q[2]+1e-12) for q in ref]
        if phase=='collect':
            design = compute(states, first)
            greedy,selected,probs = sampler([x['moving'] for x in design],offset,coin)
            collection = dict(greedy=greedy,selected=selected,probabilities=probs)
    quotes = [base.quote(w,j) for w,j in zip(masses,first,strict=True)]
    probs = collection['probabilities'] if collection else [int(j==selected) for j in [None,*range(n)]]
    return dict(version='agreement-trial.v1',writePair=write,comparison=comparison,index=i,phase=phase,model=base.model,mode=mode,orders=orders,
                coin=coin,remaining=64-spent,quotes=quotes,design=design,collection=collection,
                joint=joint,selected=selected,ordering=[[.5,.5] if i<32 else [1-j,j] for j in first],
                readProbabilities=probs)


def learn(states,mode,i,samples,p,history):
    if i<48:
        if i==32:history['base']=states
        if i>=32:history.setdefault('events',[]).append(samples)
        out=base.advance(states,'myopic',i,samples)
        if i==47:
            special={'static':start(len(states)),'reset':start(len(states)),'frozen':history['base']}
            if mode=='shuffle':special[mode]=shuffle(history['base'],history['events'])
            if mode in special:
                out=[dict(y,allocation=x['allocation']) for x,y in zip(special[mode],out,strict=True)]
        return out
    if mode in ('hold','frozen','static'):return states
    if not p['writePair']:samples=[dict(s,disclosed=None) for s in samples]
    out=base.advance(states,'myopic',i,samples)
    if mode=='reset':out=[dict(s,allocation=base.initial) for s in out]
    return out

"""Independent four-window verifier. Integrate vector-valued measures over
observable histories. Only the pooled law selects a role, including in the
stress test. The historical scorer separately checks actions and outcomes.
"""
import sys
from pathlib import Path
from math import fsum
from functools import lru_cache

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch142'))
import verify as native
four=native.four
H,L,GRID,BITS,check=four.H,four.L,four.GRID,four.BITS,four.check
LEGACY={'risk','impact','noRead'}
LOCKED={'static','reset','frozen'}

@lru_cache(None)
def tables():
    return [[row[75*k:75*(k+1)] for row in four.likelihoods()] for k in range(7)]

def kernel_values(state,rank,ref,locked):
    probs=state['probabilities']
    laws=[[four.sumprod(row,w) for row in table] for table,w in zip(tables(),state['states'])]
    for law in laws:check(fsum(law),1.)
    def payoff(read):
        # For each visible history store one residual word law per kernel.
        histories={}
        k=rank if read is None else read
        rewards=[0.]*len(laws)
        for z,bits in enumerate(BITS):
            keep=H if read is None or bits[k] else L
            for j in (0,1):
                key=(j,bits[j],None if read is None else bits[k])
                p=keep if k==j else 1-keep
                measure=histories.setdefault(key,[[0.]*64 for _ in laws])
                for h,law in enumerate(laws):
                    row=law[64*z:64*(z+1)]
                    if bits[j]:rewards[h]+=p*fsum(row)
                    for i,x in enumerate(row):measure[h][i]+=p*x
        for stride in (16,4,1):
            children={}
            for history,measure in histories.items():
                cells=[[fsum(row[z*stride:(z+1)*stride]) for z in range(4)] for row in measure]
                joint=[four.sumprod(probs,col) for col in zip(*cells)]
                k=rank if locked else four.first([v/fsum(joint) for v in joint],ref)
                for j in (0,1):
                    p=H if j==k else 1-H
                    for h,row in enumerate(cells):rewards[h]+=p*(row[2-j]+row[3])
                    if stride==1:continue
                    for y in (0,1):
                        a,b=[stride*z for z,bits in enumerate(BITS) if bits[j]==y]
                        children[history+(j,y)]=[[p*(r[i+a]+r[i+b]) for i in range(stride)] for r in measure]
            histories=children
        return rewards
    return [[10.5*(a-c)-.4,10.5*(b-c)-.4] for c,a,b in zip(*map(payoff,[None,0,1]))]

def policy(mode,state,rank,ref,draw,t):
    if mode in LEGACY:return native.acquisition(mode,state,rank,ref,draw,t)
    a=four.acquisition(mode if mode in LOCKED else 'impact',state,rank,ref,draw)
    a['version']='paired-robust.v1'
    vals=kernel_values(state,rank,ref,mode in LOCKED)
    mean=[four.sumprod(state['probabilities'],col) for col in zip(*vals)]
    check(mean,[x['net'] for x in a['forecast']['options']])
    pooled=mode=='pooled'
    floor=mean if pooled else list(map(min,zip(*vals)))
    winners=[j for j,x in enumerate(floor) if x>1e-10 and max(floor)-x<=1e-10]
    parts=[0 if winners else 16]+[16//len(winners) if j in winners else 0 for j in (0,1)]
    choice=next(i for i in range(3) if draw*16<GRID*sum(parts[:i+1]))
    stress=dict(unit='work-credit',reference='none',kernels=state['kernels'],values=vals,
        floor=floor,criterion='mean' if pooled else 'minimum')
    a.update(stress=stress,choice=choice,parts=parts,read=bool(choice),first=choice-1 if choice else rank)
    return a

def config(case,mode,series):
    cfg=native.config(case,mode,series)
    if mode not in LEGACY:cfg['rule']='paired-robust.v1'
    return cfg

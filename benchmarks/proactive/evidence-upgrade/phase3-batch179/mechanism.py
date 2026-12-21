"""Synthetic complete-information decision tables only. Enumerate full trees
using lists of world IDs, without shared Bellman states or integer bitsets."""
from fractions import Fraction
from pathlib import Path
import subprocess,json,random

HERE=Path(__file__).resolve().parent
rng=random.Random(179)

def brute(v,p,worlds,remaining,d):
    lo=min(v[w] for w in worlds)
    hi=max(v[w] for w in worlds)
    best=Fraction(max(0,lo,-hi))
    next_=None
    menu=[]
    children=[]
    if d>0 and lo<0<hi:
        for j in remaining:
            options=[brute(v,p,[w for w in worlds if w>>j&1==bit],[k for k in remaining if k!=j],d-1)
                     for bit in (0,1)]
            gain=(1-p[j])*options[0][0]+p[j]*options[1][0]-4
            menu.append([j,float(gain)])
            if gain>best:
                best=gain
                next_=j
                children=[o[1] for o in options]
    return best,dict(l=lo,h=hi,v=float(best),j=next_,menu=menu,children=children)

def main():
    data=[]
    for n in range(7):
        for _ in range(3):
            values=[rng.randrange(-120,140) for _ in range(1<<n)]
            probabilities=[Fraction(rng.randrange(1,10),10) for _ in range(n)]
            for depth in range(5):
                _,expected=brute(values,probabilities,range(len(values)),range(n),depth)
                data.append(dict(v=values,p=list(map(float,probabilities)),d=depth,expected=expected))
    subprocess.run(['node','--import','tsx',HERE/'mechanism.mjs'],input=json.dumps(data).encode(),
                   cwd=HERE.parents[3],check=True)

if __name__=='__main__':main()

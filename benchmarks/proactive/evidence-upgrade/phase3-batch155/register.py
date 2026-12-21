"""Single-use local registration. Do not regenerate after acquisition."""
import json,hashlib,secrets
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
def put(name,v):
    p=HERE/name
    with p.open('x',encoding='utf8',newline='\n') as f:f.write(v)
    return hashlib.sha256(p.read_bytes()).hexdigest()
def draw():return secrets.randbits(48)
def main():
    previous=HERE.parent/'phase3-batch154'
    files=sorted((ROOT/'.verifier-tmp/b155-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert len(files)==13
    sources=[]
    cases=[]
    for i,p in enumerate(files):
        m=json.loads(p.read_bytes())
        sources.append(dict(**m['spec'],hash=put(f'meta-{i}.json',p.read_text())))
        for rep in range(2):
            draws=[[draw(),draw()] for _ in range(96)]
            swaps=[secrets.randbits(1) for _ in range(96)]
            for order in range(2):
                cases.append(dict(key=secrets.token_hex(8),source=i,repeat=rep,order=order,
                                  draws=draws,swaps=swaps,flips=swaps,coins=[x[0] for x in draws[:16]]))
    spec=dict(version='inspection-trial.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B154 all 104 complete positive paired readings with fixed final 64 UTC days through 2026-12-13, no replacements',
        arms=['randomized','retain','mask','free','frozen','reset','static','shuffle','round','continuous'],
        planner='B149 direct ordering. 16 round-robin, then compare memory of additional verified paired labels vs direct evidence only. Stop extra updates from 48. Common direct updates continue.',
        lottery='Independent 48-bit tapes per panel. Retain iff coin < 2^47 when test proposals differ. Agreeing actions have unit propensity.',
        primary='Realized test logical incremental credit retain minus mask conditional on this finite tape of native draws. Center eligible rescue outcomes at 1/2 with inverse propensity. Subtract known cost difference. 95% two-sided randomization radius in half hits from worst absolute tail over counts of equal outcome double-eligible pairs. Intersect with logical feasible bounds. Require both ESS>=64.',
        gates='Require positive lower bound, native metered and logical test gain vs mask/frozen/reset/static/shuffle/free/round/continuous, positive last 24 vs mask, at least 5 streams. No deployment in this experiment.',
        secondary='Uncentered IPS, exact side intervals, joint Brier and predicted rescue Brier, agreement and error breakdown, no tuning.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/p for p in ('file-inspection-experiment.ts','file-inspection-trial.ts'))
    paths.update([previous/'score.py',previous/'binding.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

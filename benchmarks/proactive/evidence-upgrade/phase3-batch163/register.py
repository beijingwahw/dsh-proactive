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
    previous=HERE.parent/'phase3-batch162'
    files=sorted((ROOT/'.verifier-tmp/b163-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert len(files)==10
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
    spec=dict(version='inspection-regret.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..162 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['behavior','minimax','paired','direct','pure','average','shuffle','train','static','reset','myopic'],
        planner='Identical B159 randomized collection through 47. Freeze two beliefs, dispatch-only and paired. Enumerate full vectors at horizon one. Minimize maximum regret in the two laws after rounding candidate payoffs to microcredits. Prefer pure on ties. Round mixture to an even count on the 48-bit grid. Test coin independent of file dispatch draws. No outcome-dependent changes.',
        controls='Paired and direct optimize their respective predictions. Pure forbids mixtures. Average optimizes the midpoint. Shuffle rotates collection extras within direct strata then plays minimax. Train freezes the step 32 posterior. Static uses prior. Reset updates then resets daily. Myopic keeps updating on complete available feedback. Test Brier uses chosen model, midpoint for minimax, behavior, pure, shuffle and average.',
        primary='Total logical credit minimax minus direct on days 48..95. Compare realized separately from expected conditional on the fixed archive, collection and dispatch draws. Metered deducts full process CPU and wall across all phases. Same collection across arms. No population inference or production promotion.',
        identification='Behavior mixes direct and minimax equally on joint vectors. Conditional HT on success-function equivalence classes with .5 centering, exact cost contrast. ESS >=64 each, full coverage, max weight 2. Intersect 95% two-sided Hoeffding interval over independent behavior coins with feasible envelope from disclosed bits. No other OPE contrast.',
        gates='Five disjoint sources. Strict positive logical, metered and final 24 logical vs all nine controls except behavior. Positive fixed archive expected gain over direct and positive lower endpoint of the behavior-only interval (>1e-9 credits).',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-regret.ts','file-inspection-regret-trial.ts','file-inspection-experiment.ts'])
    paths.add(ROOT/'src/core/off-policy-evaluation.ts')
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','score_native.py','frozenComparison.json'])
    paths.update(HERE.parent/'phase3-batch160'/name for name in ['grade.py','enumerate_design.py'])
    paths.update(p for i in range(125,163) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,163) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

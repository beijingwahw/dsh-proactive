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
    previous=HERE.parent/'phase3-batch158'
    files=sorted((ROOT/'.verifier-tmp/b159-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-design.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B154 all 104 complete positive paired readings with fixed final 64 UTC days through 2026-12-15, no replacements. Require each URL resolved and at least two host names, disjoint from all B125..158 snapshots and earlier admitted sources in registered order.',
        arms=['design-random','design','design-mask','design-shuffle','design-fixed','design-now','design-round','design-continuous','retain','free','frozen','static','reset'],
        planner='B156 direct order. During 16 collection rounds maximize one-step expected value of observing a pair for the next immediate allocation, integrating over every other direct update under conditionally independent streams, including upper-tail disclosures. At test use immediate allocation with prior paired evidence and common direct updates. Only continuous uses new test pairs. Mask shares exact initial choices then uses direct. Shuffle rotates additional labels within reference hit strata at the collection boundary.',
        lottery='In collection spend one read each round. Except round-robin and historical controls, 3/4 on greedy plus 1/4 uniform by floor cumulative 48-bit grid. In design-random test use independent fair allocation between design and mask only on disagreement. Native draws separate and fixed.',
        primary='Finite test logical credits design minus design-mask, conditional on shared realized acquisition phase and fixed native draws. Centered IPS on eligible rescues. Two-sided 95% exact randomization half-hit radius maximizing tail over unknown double outcomes. Intersect with feasible range. ESS>=64 both, max weight <=2.',
        gates='Require positive lower endpoint, at least five sources after exact hostname exclusion, positive test logical and metered gain vs every non-behavior control, positive last 24 vs design-mask and positive logical net over collection plus test vs design-round and design-now. No production promotion.',
        secondary='Rank flips relative to a fixed rival, actual upper-tail information, known collection propensities, predicted one-step value vs calibrated joint outcomes, immediate rescue separate from test. No long-term OPE across different collection histories.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(p for i in range(125,159) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update(ROOT/'src/runtime'/name for name in ('file-inspection-design.ts','file-inspection-design-trial.ts'))
    paths.update(HERE.parent/'phase3-batch156'/name for name in ['grade.py','review.py','protocol.json'])
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,159) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    paths.update([previous/'grade.py',previous/'freeze.json',previous/'protocol.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

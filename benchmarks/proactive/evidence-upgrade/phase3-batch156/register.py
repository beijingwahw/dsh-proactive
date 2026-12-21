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
    previous=HERE.parent/'phase3-batch155'
    files=sorted((ROOT/'.verifier-tmp/b156-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert len(files)==16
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
        eligibility='B154 all 104 complete positive paired readings with fixed final 64 UTC days through 2026-12-15, no replacements. Require each URL resolved and at least two host names, disjoint from all B125..155 snapshots and earlier admitted sources in registered order.',
        arms=['randomized','retain','mask','free','frozen','reset','static','shuffle','round','continuous'],
        planner='B149 direct ordering. 16 round-robin, then compare memory of additional verified paired labels vs direct evidence only. Stop extra updates from 48. Common direct updates continue.',
        lottery='Independent 48-bit tapes per panel. Retain iff coin < 2^47 when test proposals differ. Agreeing actions have unit propensity.',
        primary='Realized test logical incremental credit retain minus mask conditional on this finite tape of native draws. Center eligible rescue outcomes at 1/2 with inverse propensity. Subtract known cost difference. 95% two-sided randomization radius in half hits from worst absolute tail over counts of equal outcome double-eligible pairs. Intersect with logical feasible bounds. Require both ESS>=64.',
        gates='Require positive lower bound, native metered and logical test gain vs mask/frozen/reset/static/shuffle/free/round/continuous, positive last 24 vs mask, at least 5 streams. No deployment in this experiment.',
        secondary='Uncentered IPS, exact side intervals, joint Brier and predicted rescue Brier, agreement and error breakdown, no tuning.',
        review=dict(target='Match full behavior-only sign positive, negative, equal, or inconclusive. Paid labels linked by B155 immutable lineage. Never infer a hidden label from a prediction.',
          windows='One full, six nonoverlapping eight-day blocks, 48 individual days, all four panels. Also four single panels on full horizon. Always rebuild using only that subset. Never pool as independent replications.',
          methods=['arrival','width','uniform','forecast','exhaustive'],
          design='Equal 0.4 per detached file read. First two methods order distinct nonzero unresolved terms by arrival or descending absolute signed coefficient then revision. Use common earliest sound stopping including provably inconclusive. Exhaustive opens all remaining relevant files.',
          objective='Exact finite DP minimizing expected reads under independent revision labels for up to 14 queryable versions. Earliest term direct conditional forecast P(other qualifies given first fails), rounded to nearest 1/1024, clipped to [1,1023]. Uniform control uses 1/2. Tie by larger absolute coefficient then revision. Larger instances fall back to width.',
          metric='Complete primary full window with identical full-information decision and strictly fewer actual file reads and metered credits vs arrival and width. Secondary windows diagnostic only. CPU per ms 0.001 and wall per ms 0.0001. Repeat 5 rotated runs and use mean. Max 192 reads, no model calls. No promotion.'),
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(p for i in range(125,156) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-review.ts','file-inspection-contrast.ts'])
    paths.update(ROOT/'src/runtime'/p for p in ('file-inspection-experiment.ts','file-inspection-trial.ts'))
    paths.update([previous/'grade.py',previous/'binding.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

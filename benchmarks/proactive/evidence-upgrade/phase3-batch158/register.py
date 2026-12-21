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
    previous=HERE.parent/'phase3-batch156'
    files=sorted((ROOT/'.verifier-tmp/b158-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-mixture.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B154 all 104 complete positive paired readings with fixed final 64 UTC days through 2026-12-15, no replacements. Require each URL resolved and at least two host names, disjoint from all B125..157 snapshots and earlier admitted sources in registered order.',
        arms=['mix-random','mix','mix-fixed','mix-shuffle','retain','mask','free','frozen','reset','static','shuffle','round','continuous'],
        planner='B156 ordering. Mix the paired and direct models per stream with equal initial weights. Update by predictive likelihood of verified same-stream collection observations (joint on redirect), then only common reference labels. Select max positive expected rescue net. Fixed uses equal weights. Shuffle rotates only collection updates of the paired expert. No test pair feedback to either expert.',
        lottery='Mix vs mask per panel. Mix iff independent uniform 48-bit coin below 2^47 on disagreement. Unit propensity on agreement. Native draws independently fixed. No retries, replacements or retuning.',
        primary='Finite realized logical test credits mix minus mask. Use centered inverse propensity at one half on eligible rescues, subtract read fee difference. In registered panel then day order, take 95% normal mixture CS for half-hit errors with V=sum(squared eligible proposal count on disagreements), rho=48. Intersect with feasible range. Require ESS>=64 on both policies and max weight <=2.',
        gates='Positive final lower endpoint, at least five distinct eligible sources, positive native metered and logical test gain vs every deterministic control including mix-fixed and mix-shuffle, positive last 24 vs mask. No deployment.',
        secondary='Joint and rescue Brier, prequential log loss, decisions changed, exact realized paired comparisons and failure cases. No subgroup promotion.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(p for i in range(125,158) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.add(ROOT/'src/runtime/file-inspection-mixture.ts')
    paths.update([previous/'grade.py',previous/'freeze.json',previous/'protocol.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

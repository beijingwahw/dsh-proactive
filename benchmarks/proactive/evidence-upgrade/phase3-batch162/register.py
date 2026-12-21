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
    previous=HERE.parent/'phase3-batch160'
    files=sorted((ROOT/'.verifier-tmp/b162-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert len(files)==9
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
    spec=dict(version='inspection-agreement.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..161 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['agree','disagree','shadow','joint','myopic','single','blind','hold','frozen','static','reset','shuffle'],
        planner='Identical B159 learning through 47. Plan entire vector of action orders and up to one inspection. After 47 compare two-step forecasts with and without use of extra labels on the same state. Enact the full proposal. Retain test extra label only on pre-action exact vector agreement. One-step terminal. Both models retain the dispatch-only reference label.',
        controls='Agree vs shadow is primary. Shadow uses full planning with no extra writes at test. Disagree only writes test extras on disagreement. Joint always writes. Myopic always writes with horizon one. Single plans and updates with reference-only at test, blind also drops collection extras. Hold freezes at 48. Frozen resets to step 32 then freezes. Static uses prior, reset clears it each day. Shuffle rotates collected labels by direct stratum then follows agreement.',
        primary='Paired realized total test logical credits agree minus shadow. Endogenous paths and deterministic order allocation at test prevent off-policy identification. No production promotion or population confidence interval.',
        gates='Five disjoint sources. Positive test logical and metered gain over all controls. Positive final 24 logical gain over shadow, single, joint and disagree.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-agreement.ts','file-inspection-joint.ts'])
    paths.update(HERE.parent/'phase3-batch161'/name for name in ['credit.json','replay.json','joint_oracle.py','credit.py','trial.ts','score_native.py','protocol.json'])
    paths.update(previous/name for name in ['enumerate_design.py','data.py','binding.json'])
    paths.update(p for i in range(125,162) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update(ROOT/'src/runtime'/name for name in ('file-inspection-expiry.ts','file-inspection-loss-limit.ts'))
    paths.update(HERE.parent/'phase3-batch156'/name for name in ['grade.py','review.py','protocol.json'])
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,162) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    paths.update([previous/'grade.py',previous/'freeze.json',previous/'protocol.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

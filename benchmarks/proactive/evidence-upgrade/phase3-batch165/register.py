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
    previous=HERE.parent/'phase3-batch164'
    files=sorted((ROOT/'.verifier-tmp/b165-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert len(files)==12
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
    spec=dict(version='inspection-value.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..164 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['lookahead','greedy','entropy','none','two','myopic','frozen','static','reset','shuffle'],
        planner='B159 shared history to 47. Keep the direct-only ordering from 47, update paired belief on all marginal observations at 48..63. Before 64, pay .4 to learn the other unknown bit for up to two distinct historical operations. Recompute only the conditional likelihood. Commit order and allocation, one mandatory inspection on each of 32 future dates. Ties by first index. No test feedback update except myopic and reset.',
        controls='Lookahead optimizes model expected 32-date payoff minus audit costs with optional second audit. Greedy horizon one, entropy pays twice for maximum Bernoulli variance, none pays zero, two greedily maximizes one-step value but always pays twice. Myopic starts as none and updates each future step. Frozen uses day 47, static and reset use prior, shuffle rotates collected extra labels by direct hit then learns review marginals.',
        primary='Lookahead vs none in future logical credits net of all audit costs. Check whole run metered costs including agent work CPU and host wall, not subprocess startup CPU. Final 16 logical excludes earlier costs. Integrate dispatch on actual policy path, conditional diagnostic for myopic. Panel versions are paired, not independent. No OPE identification.',
        gates='Five distinct sources and strictly higher total logical, metered, last 16 logical and integrated credits than every control. No production authority.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=50),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-value.ts','file-inspection-adaptive.ts'])
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','native.json','temporal.json','audit_oracle.py'])
    paths.update(p for i in range(125,165) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,165) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

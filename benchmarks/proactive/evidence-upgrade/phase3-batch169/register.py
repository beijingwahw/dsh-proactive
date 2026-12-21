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
    previous=HERE.parent/'phase3-batch168'
    files=sorted((ROOT/'.verifier-tmp/b169-meta').glob('*--*.json'),key=lambda x:x.name.lower())
    assert 5<=len(files)<=12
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
    spec=dict(version='inspection-window.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B168 dates. First five eligible in registered order, exclude unresolved and all B125..168 hosts. Retain a shortage as underpowered, no replacements.',
        arms=['window','myopic','first','second','masked','frozen','static','reset','shuffle','never'],
        planner='Fixed history through day 63 (B168 collection, direct feedback, no archive). From day 64 one optional read expires at the end of each nonoverlapping two-day block. Enumerate all first roles and one read today or wait for direct outcomes. If used, tomorrow optimizes only the direct roles. Else tomorrow may still read. Conditional independence across streams, fixed latent component within stream, exact two-date horizon, no terminal bonus.',
        controls='Same prior, direct action law, data, permissions and caps. Myopic ignores continuation. First and second permit a myopic read only on one of the two dates. Masked uses only direct feedback during evaluation and models this restriction. Frozen holds day 63 fixed. Static and reset both start evaluation from the prior and cannot carry new information. Shuffle rotates evaluation feedback between streams. Never learns direct feedback without any evaluation read.',
        primary='Window minus myopic on evaluation logical work credits across all four matched panels. Each verified goal is worth 10, a miss costs 0.5, reasoning 0.2, wait 0.1, action 1, verification 0.4, each actual probe 0.4. Subtract CPU and wall for net. Fixed draws shared across arms. Integrated score averages conditional dispatch only, not whole paths. Report early, late, all costs, Brier on all four outcomes, pair timing and no-read. No IPS or population estimate.',
        gates='Require five sources, valid evidence/recovery, both timing decisions, strictly positive logical, metered, late and integrated contrasts versus myopic, first, second, frozen, reset, static, shuffle, masked and never plus 3/4 positive logical panel contrasts against myopic. Never deploy from this offline trial.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=32,perEvaluationPair=1),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    # The trial policy and scorer are separately frozen before reading labels.
    print('Protocol',hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest())
if __name__=='__main__':main()

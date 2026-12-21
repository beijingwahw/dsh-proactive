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
    previous=HERE.parent/'phase3-batch163'
    files=sorted((ROOT/'.verifier-tmp/b164-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-transfer.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..163 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['adaptive','one','complete','none','first','second','myopic','static','reset','shuffle'],
        planner='Identical B159 history to 47. No inspections on dates 48..63, freeze dispatch-only ordering and paired model. Compare rotating inspection with inspection maximizing predicted rescues under that common order. Charge 0.4 per audit, limit 16, one unknown role per eligible distinct historical miss. Equal widths, chronological tie after conditional score. Commit once before 64, then evaluate on unseen dates 64..95.',
        controls='Adaptive plans to quota under worst historical regret plus reads. One replans horizon one, complete exhausts eligible queries up to quota, none uses minimax with no queries. First always rotates, second always uses learned allocation. Myopic updates both choice and order on all available future feedback. Static and reset use the symmetric prior. Shuffle rotates collected extra labels by direct hit then freezes the learned allocation. All future policies inspect once daily.',
        primary='Future total logical credits adaptive minus none after charging every audit. Also compare expected logical conditional on realized future dispatch tapes by using both actually executed frozen endpoints. Historical risk is a diagnostic only. Controller CPU and wall from host trial plus child work CPU, excluding child startup CPU. No long-horizon OPE support or population inference.',
        gates='Five distinct sources and positive total logical, metered and final 16 logical over every control. Positive expected logical vs each of the other five historical choice protocols. No production authority.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-audit.ts','file-inspection-transfer.ts','file-inspection-archive.ts','file-inspection-review.ts','file-inspection-revision-bounds.ts'])
    paths.add(ROOT/'src/core/off-policy-evaluation.ts')
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','score_native.py','review.json','linked.json','factorial.json','menu_oracle.py'])
    paths.update(HERE.parent/'phase3-batch160'/name for name in ['grade.py','enumerate_design.py'])
    paths.update(p for i in range(125,164) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,164) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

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
    previous=HERE.parent/'phase3-batch165'
    files=sorted((ROOT/'.verifier-tmp/b166-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-renewal.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..165 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['duration','renew','limited','free','force','none','greedy','lookahead','myopic','frozen','static','reset','shuffle'],
        planner='Days 0..63 from B165. Duration fixes the no-audit first roles and comparator at day 63. Each future date update allocation from actual facts. A switch reserves 10.5 credits. Bound cumulative prefix loss by 11.3 including up to two .4 archive fees. Reopen only earlier ambiguous comparator misses, when the expected gain beats the fee. For an otherwise blocked switch, condition on each latent component pair and sum the incremental value up to first possible loss or expiry, assuming no more queries and fixed proposal. Otherwise price one date only. Choice expires each date. One disclosure at most per date. Tie by first offered operation.',
        controls='Renew uses only next-day value. Limited is identical without disclosure. Free updates allocation without reserve or disclosure. Force pays when a query is feasible even at negative value. Also run the B165 no-audit, one-step and two-step audits, daily myopic updating order too, frozen day 47, prior, step reset and rotated feedback. Same model, canonical role pair, dispatch grid, permissions and total cap.',
        primary='Duration minus limited in 32-day logical return after all audit fees. Verify actual prefix return relative to none under identical exogenous draws each day. Metered score includes host CPU and wall plus review agent work CPU excluding startup CPU. Late score includes audit fees at 80..95. Integrated scores condition on realized adaptive paths. No off-policy identification.',
        gates='Five distinct sources. Positive total logical, metered, late logical and integrated vs every control. At least one duration query and all constrained prefixes certified. No production authority. Earlier development replay is diagnostic only.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=50),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-exposure.ts','file-inspection-renewal.ts','file-inspection-renewal-trial.ts'])
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','native.json','temporal.json','value_oracle.py','value_receipt.py','exposure.json'])
    paths.update(HERE.parent/f'phase3-batch{i}'/(name+'.json') for i in [155,156,158,159,160,162,163,164,165] for name in ('inputs','prior'))
    paths.update(p for i in range(125,166) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,166) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

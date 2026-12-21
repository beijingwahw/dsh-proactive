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
    previous=HERE.parent/'phase3-batch166'
    files=sorted((ROOT/'.verifier-tmp/b167-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-factorial.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..166 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['reconcile','learn','both','masked','unpaid','passive','duration','force','limited','free','none','myopic','frozen','static','reset','shuffle'],
        planner='Days 0..63 same as B166. Fix role order and comparator at day 63. One daily inspection, switches reserve 10.5 against 11.3 prefix loss. During 64..67 prefer highest net alternative to comparator until an ambiguous comparator miss or query. After that choose highest net bid subject to reserve. Four paid arms read the oldest ambiguous miss on next feasible date even if predicted value is negative, once at most for .4. Use identical reference dispatch observations for six matched arms. Exclude all subsequent extra labels except the designated receipt. No terminal credit for learning.',
        interventions='2x2 release a disproven loss and/or update posterior from the verified answer. Reconcile release only. Learn update only. Both, masked neither. Unpaid repeats exploration without buying. Passive omits forced exploration and purchase. Same draws, paired role reversal within each of two repeats. Report four panel contrasts, leave-one-panel-out sums and count changed allocations. No independent replication claim.',
        contrasts='Reconcile minus unpaid primary. Report reconcile minus passive, unpaid minus passive, masked minus unpaid, release without and with update (reconcile minus masked, both minus learn), update without and with release (learn minus masked, both minus reconcile), interaction (both minus learn minus reconcile plus masked). Sum logical, metered, late, conditional integrated, hits. Average Brier loss across panels.',
        controls='Also run B166 duration, force, limited and free with full action-dependent observations and up to two archive queries. Day 63 freeze, myopic updating order too, frozen day 47, prior, step reset and rotated feedback. Same model and total caps. Only matched arms isolate uses of a single answer.',
        primary='Reconcile minus unpaid in 32-day logical return after all audit fees. Check actual prefix return vs none under common exogenous draws. Metered subtracts host CPU and wall and review agent work CPU excluding startup CPU. Late score includes 80..95 audit fees. Integrated uses realized paths. No off-policy identification.',
        gates='Five distinct sources. Strictly positive total logical, metered, late logical and integrated vs every control. At least one reconcile query, all constrained prefixes certified and logical improvement over unpaid on at least three panels. No production authority. Earlier development replay exploratory only.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=50),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-factorial.ts','file-inspection-factorial-trial.ts','file-inspection-exposure.ts','file-inspection-renewal.ts','file-inspection-renewal-trial.ts'])
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','native.json','renewal_oracle.py','channels.json','duration.json','ablation.json'])
    paths.update(HERE.parent/f'phase3-batch{i}'/(name+'.json') for i in [155,156,158,159,160,162,163,164,165,166] for name in ('inputs','prior'))
    paths.update(p for i in range(125,167) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,167) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

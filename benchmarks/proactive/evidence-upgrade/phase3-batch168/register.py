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
    previous=HERE.parent/'phase3-batch167'
    files=sorted((ROOT/'.verifier-tmp/b168-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-option.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='B160 same dates. First five eligible in registered order. Resolve each host, exclude all B125..166 hosts and prior accepted hosts. No replacement or tuning after outcomes.',
        arms=['reconcile','learn','both','masked','unpaid','passive','delay-reconcile','delay-learn','delay-both','none','myopic','frozen','static','reset','shuffle'],
        planner='Days 0..63 use the same precommitted review. After day 63, maintain a shared baseline-relative reserve. For each unresolved revision, compare query-now, wait and no-query branches using a common contrast certificate. Query only when the lower certificate remains positive after query, waiting and reserve costs. Otherwise wait and re-evaluate after factual transition. The certificate never fabricates a probability and never observes a hypothetical archive.',
        interventions='Three paid option arms use the same fixed revision and differ in whether a verified answer releases a conservative loss, updates the posterior, or both. Matched arms remain for direct decomposition. Unpaid and passive controls isolate exploration. The delayed arms must replay the same actions and labels as the corresponding early arms, with no early archive read when the certificate is non-positive.',
        contrasts='Primary delayed-reconcile minus unpaid. Report early reconcile minus unpaid, delayed minus early, delayed minus unpaid, and update/release decomposition. Every contrast is paired by source, repeat, role order and exogenous draw. No population advantage claim.',
        controls='All arms share model, permissions, action budget, risk limit and fixed random tapes. The decision record stores current action, both conditional branches, lower and upper certificate, query cost, wait cost, reserve cost, real choice probability and the resulting action.',
        primary='Delayed reconcile minus unpaid in 32-day logical return after all archive fees and wait costs. A delayed receipt is valid only when the host authenticates the registered immutable revision. No off-policy estimate is emitted when the first query destroys support.',
        gates='Five distinct sources, strict provenance and action support. Positive logical, metered, late and integrated results against unpaid are required for promotion. Delayed and early traces must have identical common actions through the first actual receipt. No production authority.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=50),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(ROOT/'src/runtime'/name for name in ['file-inspection-factorial.ts','file-inspection-factorial-trial.ts','file-inspection-option.ts','file-inspection-option-controller.ts','file-inspection-deferred.ts','file-inspection-exposure.ts','file-inspection-renewal.ts','file-inspection-renewal-trial.ts'])
    paths.update(previous/name for name in ['freeze.json','binding.json','protocol.json','native.json','factorial.json','deferred.json'])
    paths.update(HERE.parent/f'phase3-batch{i}'/(name+'.json') for i in [155,156,158,159,160,162,163,164,165,166,167] for name in ('inputs','prior'))
    paths.update(p for i in range(125,168) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,168) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

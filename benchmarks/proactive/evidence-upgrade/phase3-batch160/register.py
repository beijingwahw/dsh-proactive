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
    previous=HERE.parent/'phase3-batch159'
    files=sorted((ROOT/'.verifier-tmp/b160-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    spec=dict(version='inspection-expiry.v1',sources=sources,train=32,collect=16,evaluate=48,
        eligibility='B154 all 104 complete positive paired readings with fixed final 64 UTC days through 2026-12-15, no replacements. Require each URL resolved and at least two host names, disjoint from all B125..159 snapshots and earlier admitted sources in registered order.',
        arms=['expiry-random','expiry','expiry-mask','expiry-single','expiry-clock','expiry-ttl','expiry-early','expiry-limit','expiry-always','expiry-shuffle','free','frozen','static','reset'],
        planner='B159 reference, 16 randomized design reads. Test paired vs direct models both update only on reference. Each stream starts paired with probability one. After observing, Bayes update for survival of paired pricing, then permanent transition to direct with probability 1/16. At each step price by the predicted mixture. Use paired likelihood only on a read shared by both proposals and two actually seen roles. Disagreements never reveal additional information to the forecaster. No hidden labels or test-pair updates to experts.',
        controls='Mask chooses direct. Single uses only direct observations for survival. Clock uses (15/16)^age. TTL uses paired only for first 16 test days. Early accepts first eight raw disagreements. Limit uses B158 one-hit loss account. Always uses paired throughout. Shuffle rotates only additional collection labels within direct hit strata. Same B156 free, frozen, static, reset controls.',
        lottery='B159 3/4 greedy, remaining quarter uniformly sampled over streams on integer grid in collection. Independently uniform 48-bit draws. Test fair coin only on expiry vs mask disagreement. Common observations guaranteed invariant under opposite test coins. Unit propensity on agreement.',
        primary='Fixed realized test logical credits expiry minus expiry-mask. B156 exact worst-case two-sided 95% half-hit randomization radius intersected with feasible range. Both ESS>=64 and maximum weight <=2.',
        gates='Positive lower endpoint, at least five host-disjoint sources, positive test logical and metered gains vs all non-behavior controls, positive final 24 logical gain vs direct, fixed clock, TTL, early, loss limit, always, single and shuffle. No production promotion.',
        secondary='Test joint and rescue Brier. Reconstruct full duration probabilities, replay opposite test coins, log common pair opportunities and their effect on test choices. Attribute verified wins/losses separately for both halves. No retuning.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=64),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    paths={ROOT/p for p in json.loads((previous/'freeze.json').read_bytes())}
    paths.update(HERE.glob('*.*'))
    paths.update(p for i in range(125,160) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'))
    paths.update(ROOT/'src/runtime'/name for name in ('file-inspection-expiry.ts','file-inspection-loss-limit.ts'))
    paths.update(HERE.parent/'phase3-batch156'/name for name in ['grade.py','review.py','protocol.json'])
    paths.update((HERE.parent/f'phase3-batch{i}'/'protocol.json') for i in range(125,160) if (HERE.parent/f'phase3-batch{i}'/'protocol.json').is_file())
    paths.update([previous/'grade.py',previous/'freeze.json',previous/'protocol.json'])
    print(put('freeze.json',json.dumps({p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(paths)},indent=2)))
if __name__=='__main__':main()

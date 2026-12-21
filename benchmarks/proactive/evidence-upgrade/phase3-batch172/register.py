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
    previous=HERE.parent/'phase3-batch170'
    files=sorted((ROOT/'.verifier-tmp/b172-meta').glob('*--*.json'),key=lambda x:x.name.lower())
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
    assert len(files)==5
    spec=dict(version='inspection-excursion.v1',sources=sources,train=32,collect=16,review=16,evaluate=32,
        eligibility='First five new screened Upptime histories. Last 104 valid observations, continuous final 32 days through Dec 15. Disallow unresolved, shared and B125..169 hostnames. Report all eligible, do not replace.',
        arms=['adaptive','random','paired','direct','frozen','reset','static','shuffle','never'],
        planner='Common history through 63. Both predictors receive the verified reference action. Only one sees test-time extra bits. One optional probe at opening, next day uses the same full posterior rule with direct actions only. Compare both opening policies. Adaptive weight is 3/4 paired after strictly positive accumulated lower bound, 1/4 after negative upper bound and 1/2 otherwise. Same actions merged with probability one.',
        controls='Random uses fair coins. Paired always uses the extra-bit proposal. Direct uses the reference proposal at opening. Frozen holds the learned predictor, reset and static use the original prior, shuffle rotates samples. Never blocks all test reads. Same permissions and caps.',
        primary='Adaptive minus paired on evaluation logical credits summed across four dependent panels. Also compare every arm, measured net, late, conditional integrated, Brier and openings. Two-date excursion compares paired minus direct given factual history, same dispatch draws, immediate and day-two feedback. Partial identification uses only observable facts. Oracle evaluation uses held-out files separately.',
        gates='Require at least four sources, nonuniform adaptive probabilities, 3/4 positive primary panels, strictly positive logical, metered, late and conditional integrated contrasts vs all controls. Require positive lower bound for joint excursion on the random arm and independent recovery checks. No deployment. Do not report IPS point if support missing, ESS below 20 per arm, max weight above four or bounds cannot establish direction.',
        cap=dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,actionsPerStream=96,inspectionsPerPanel=32,perEvaluationPair=1),
        costs=dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
        tapes=[[draw() for _ in range(96)] for _ in range(4)],cases=cases)
    put('prior.json',(previous/'prior.json').read_text())
    put('protocol.sha256',put('protocol.json',json.dumps(spec,indent=2))+'\n')
    print('Protocol',hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest())
if __name__=='__main__':main()

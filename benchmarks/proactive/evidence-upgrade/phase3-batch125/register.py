"""Write once before fetching outcomes. Source eligibility uses metadata only."""
import json,hashlib
from pathlib import Path
from itertools import combinations
from secrets import randbelow,token_hex
HERE=Path(__file__).resolve().parent
HASHES=['65c2693ed383cd95f6ca4c337b6ffc014e9bf931c47a7538af4973acfba56cdf','15de5a85ed17980366521d0dfdff27777d4f6caf886995a08309e14a0d8b8994','00750db593a898f24739928f0ca500e8dce95498b76d62610cf9fbbc37a6746a']
spec=dict(version='paired-stream.v1',sources=[],train=32,evaluate=64,
    tasks='Use every within-source pair in both orders. For each source take most recent 104 shared up, positive UTC readings through 2026-12-12. Fixed median of first eight dates per site. Floor 1000*ms/median. The next 32 and last 64 in time order are training and evaluation. If insufficient stop and report.',
    arms=['active','masked','passive','frozen','reset','swapped','static','independent','paced','pacedMask','naive'],
    model='Fresh one-task margin-response.v1 instances. Order canonical roles by descending host probability. If allowed, inspect preferred then let native responder rerank. Actual 48-bit action draws shared. Host world is a latent Markov mixture: marginal levels .1,.3,.5,.7,.9, uniform, dependence -.75,0,.75 along Frechet interval from independence, uniform, hazard 1/24 to reset before each window. Condition only on timely selected label plus distinct paid observation. Partial likelihood by summing missing cells.',
    policy='One optional inspection in each group of four. Train with first in each group. During evaluation compare net immediate rescue 10.5*(difference of integer grid thresholds over grid)*Pr(preferred fails,other wins)-.4 with expected option value of waiting under empirical last 16 gross offers. Max with never reading, buy on ties only if net positive. Recompute next window. No guaranteed optimality.',
    controls='Masked sees only final labels during all learning. Passive never inspects. Frozen keeps full training posterior and offer distribution. Reset uses initial prior without history in evaluation. Swapped interchanges observed scope identity in evaluation. Static fixed first role and first read of each group. Independent restricts latent dependence to zero. Paced and pacedMask use identical first-of-four purchase schedule throughout. Naive drops singly observed outcomes on paid tasks, retains passive actions. Controls train with full history except masked, pacedMask, naive, independent, passive and static. Frozen, reset, swapped and full have identical training.',
    score='Report pre-read joint log loss, Brier of discordance and both marginal forecasts, hits, direct rescues vs same-draw local reference, machine-adjusted and logical net. Separate non-purchase windows for paced vs pacedMask. Recompute from original bytes and branch receipts. No unsupported OPE.',
    primary='Require positive evaluation goals, logical and metered net of active vs masked, passive, reset and static, and strictly positive downstream goals of paced vs pacedMask on non-purchase windows. Compare frozen and swapped. Never promote automatically.',
    promotion='Also require better total goals and both net measures than every other arm, positive active vs passive and masked net for both orders and every source deletion, and better joint log score than independent. No iid claims.',
    costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
    cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),cases=[])
for i,h in enumerate(HASHES):
    raw=(HERE/f'meta-{i}.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==h
    source=json.loads(raw)['spec']
    spec['sources'].append(dict(**source,hash=h))
    for a,b in combinations(range(len(source['sites'])),2):
        tape=[[randbelow(2**48),randbelow(2**48)] for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(source=i,pair=[a,b],order=order,key=token_hex(8),draws=tape))
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest())

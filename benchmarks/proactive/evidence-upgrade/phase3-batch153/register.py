"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert count==12
spec=dict(version='paired-recovery.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['full','rotate','patrol','baseline','original','free','actual','frozen','static','reset','shuffle'],
 planner='B152 stationary exact planner with two near-consensus cells. Reference action and reference option values frozen before control. Full after >=4 consecutive visible misses prefers opposite of last actual role instead of direct reference. At indices 32,40,...,88 during a drought inspect reference first role instead of direct. Leave paid choices alone. One read per block of four in first two slots, no other purchases. Fixed role order on training tape. One-step forecasts priced for all admitted options.',
 controls='Original B152 plain. Baseline B152 plus consensus. Rotate removes forced read. Patrol removes role rotation. Free removes all purchases. Actual suppresses separate extra evidence. Frozen stops posterior and drought updates after training. Static ignores all evidence. Reset reinstates the prior and empty history each step. Shuffle swaps feedback and actual role on the tape. Controls otherwise use full. Coins unused.',
 events='For evaluation index 32..92 inclusive after four consecutive both-fail pairs and now any pass, measure tasks to next actual hit from here (0..3, else 4), sum over events, also immediate hits. Separate one-sided from joint recovery. Persistent blocks start on evaluation multiples of four after four both-fails and four further both-fails, count reads. Hidden pairs for scoring only. Unique owner support ignores repeats, mirrors and redraws.',
 primary='At least five distinct eligible owners, three owners with recoveries and three with persistent blocks. Strictly smaller native summed capped delay and positive total logical and metered net vs baseline, rotate and patrol. Fewer persistent reads vs original. Positive native follow-up hits (last two of each block), logical and metered net vs frozen and free. Positive redraw mean logical contrasts vs baseline, rotate, patrol, frozen and free and positive redraw mean follow-up vs frozen and free. All required. No automatic promotion.',
 secondary='Per-owner contrasts and support, all arm totals, one-step calibration and interventions. Synthetic permanent and transient recoveries after complete failure, dispatch tails, no-recovery costs and previous archives reported separately. No unsupported OPE or imputed behavior.',
 redraw='16 common SHAKE256 tapes [version,source,repeat,rep] 704 bytes order first32 mod2, flips next96 mod2, next576 big-endian 48-bit action draws. Redraw from training. Mirrors share draws. Native operation costs on fixed tape only.',
 cap=dict(actions=96,reads=16,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(count):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(2):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        flips=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,swaps=swaps,flips=flips))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())

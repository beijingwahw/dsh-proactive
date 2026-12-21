"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-memory.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least four complete sources to assess primary.',
 arms=['compact','full','aware','naive','select','first','next','entropy','decode','frozen','reset','shuffle','static','noRead'],
 policy='Same B125 training and B130 seven-component adaptive filter. Six metadata sources, matched draws, 32 training and 64 evaluation tasks, one fair inspection per four evaluation tasks except noRead. Score predictions as made, before acquisition. On verified paid redirection, compact uses only authenticated action draw and action outcome when L<=draw<H. At draw>=H inspect the extra bit up to four times per series, else retain action outcome alone. Draw is unavailable to aware/select/first/next/entropy. This is a limit on supplementary labels admitted to the learning filter, never on the audit trail. Reconstructed labels require verified original inspection.',
 controls='Full admits all available bits. Decode uses only draw, never extra label. Aware marginalizes the omitted bit with exact native redirection likelihood. Naive retains chosen bit ignoring selection. First admits first four redirection bits. Select admits up to four on strictly positive (>1e-12) projected decision value at uninspected lags 1..15 truncated at end. Compute expected improvement in optimal native choice with and without the bit under no intervening observations. Next uses only lag one. Entropy uses binary entropy >=0.5 natural units. All capped nondraw arms use aware otherwise. Frozen fixes training. Reset and static uniform. Shuffle full feedback with registered role swaps. NoRead follows full without eval probes.',
 score='At least four eligible sources. Memory hypothesis requires full strictly above aware and naive in common uninspected hits, expected hits integrating current action, logical and metered net. Also higher uninspected hits vs frozen/reset/shuffle/static, higher logical and metered net vs noRead. Require positive free-hit difference vs aware in every leave-one-source-out, and mean vs aware in 64 fresh paired draws with training fixed. Compression separately requires compact matching all full actions, forecasts, kernel probabilities and states, <=4 extra labels per series, and fewer extra labels overall. Value selection separately requires select above first, next, entropy and aware in uninspected hits, expected hits, logical and metered net and mean uninspected hits in 64 fresh paired draws. Single-write diagnostic on common full histories vs selection-aware omission, fixed future draws with 3 and 15 windows of matched follow-up. No promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(6):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(2):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())

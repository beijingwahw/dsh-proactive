"""Frozen finite population. Only the third (information) tape is resampled."""
from pathlib import Path
import hashlib
import json
from secrets import randbelow, token_hex

HERE=Path(__file__).resolve().parent
OLD=HERE.parent/'phase3-batch120'
sha=lambda x:hashlib.sha256(x).hexdigest()
BASE='fbfef0670d6ef87ab32c2bb195dcdef0cf086ca8dab56de23577fe96907465ac'
MODEL='c7eea5c07ce41acf9a77e15d6625ef1bebc4f450f5295aa4a1e0f3f34b6886dc'
BINDING='7b26c05a6c341608d42edda1ce85ec38f518985758c09ec1fe7359c27b56dc6e'
ARMS=['targeted','uniform']
GRID=2**48

def inputs(cases):
    assert sha((OLD/'inputs.json').read_bytes())==BASE
    assert sha((OLD/'model.json').read_bytes())==MODEL
    assert sha((OLD/'binding.json').read_bytes())==BINDING
    original=json.loads((OLD/'inputs.json').read_bytes())
    assert sha((OLD/'protocol.json').read_bytes())==original['protocol']
    conf=json.loads((OLD/'protocol.json').read_bytes())
    spec=dict(version='targeted-stopping-law.v1',registeredBase=BASE,model=MODEL,binding=BINDING,
        arms=ARMS,train=8,evaluate=16,budget=original['budget'],costs=conf['costs'],
        target='audit-learned.v1 including viability with common action draws, frozen B120. No new test of transfer.',
        population='15 B120 cases x 2 column orders. Four independent information tapes per fixed trajectory, coupled across loggers. No outcome based filtering.',
        logging='Uniform over 16 buy times and never. Targeted 1/4 uniform plus 3/4 on first target buy (or never). Floor conditional cut to 48 bits at each opportunity. Both retain learned suffix.',
        estimand='Mean evaluation logical net (16 actions, [-35.6,132.8]) conditional on fixed inputs and action tapes. Horvitz-Thompson using exact product of actual stopping hazards. Metered returns separate.',
        primary='Targeted design variance <= 0.1 times uniform for absolute HT and observed ESS >=60/120 with no support error or replay mismatch. This is a design test only.',
        secondary='Recover coupled bounds on total incremental logical net using the selected and inspected results and change bits only. Validate against paired executions after freezing estimates. Measure logger return including time. No promotion.',
        gates='Require positive support, path ESS >= 30, every block, every seen target cell, max normalized weight <= .10. Else withhold estimate. No extrapolation to new tasks.',
        cases=cases)
    assert len(cases)==120 and len({c['key'] for c in cases})==120
    tasks=[]
    for n,item in enumerate(cases):
        pos=n//8
        c=original['cases'][pos]
        assert item['order']==n//4%2 and item['replicate']==n%4 and item['base']==c['key']
        assert item['block']==pos//3 and len(item['audit'])==24
        assert all(type(x) is int and 0<=x<GRID for x in item['audit'])
        values=[z[::-1] if item['order'] else z for z in c['values']]
        tasks.append(dict(key=item['key'],values=values,
            draws=[d[:2]+[u] for d,u in zip(c['draws'],item['audit'],strict=True)]))
    data=json.dumps(spec,indent=2).encode()
    bundle=dict(protocol=sha(data),arms=ARMS,train=8,evaluate=16,budget=spec['budget'],cases=tasks)
    return data,json.dumps(bundle,separators=(',',':')).encode()

if __name__=='__main__':
    cases=[dict(key=token_hex(8),base=c['key'],order=j,replicate=k,block=i//3,
        audit=[randbelow(GRID) for _ in range(24)])
        for i,c in enumerate(json.loads((OLD/'inputs.json').read_bytes())['cases'])
        for j in range(2) for k in range(4)]
    for name,data in zip(('protocol.json','inputs.json'),inputs(cases)):
        with (HERE/name).open('xb') as f:f.write(data)
        print(name,sha(data))

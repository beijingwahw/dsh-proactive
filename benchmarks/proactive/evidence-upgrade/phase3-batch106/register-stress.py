"""Post-primary, pre-run challenge. Freeze the built policy before any draws."""
from pathlib import Path
from secrets import randbelow, token_hex
import hashlib
import json

here = Path(__file__).resolve().parent
protocol = (here/'protocol.json').read_bytes()
assert hashlib.sha256(protocol).hexdigest() == '63767b4feabb8f9570fbe6943f23383fc986617cc9a861cee48ec9572431440d'
spec = json.loads(protocol)
spec.update(classification='post-primary synthetic stress test, independent scope labels, Node 22',
            primary='sum of evaluation net credits on all four stress paths',
            bundle=hashlib.sha256((here.parents[3]/'dist/index.mjs').read_bytes()).hexdigest(),
            generatedAfter=hashlib.sha256((here/'scores.json').read_bytes()).hexdigest(),
            cases=[])
# No rejection sampling. Spells are independent per file. The paired
# half reverses scope identity but retains the exact timing and draw tape.
for family in ('independent-spells', 'independent-coin'):
    valid = []
    bits = [randbelow(2), randbelow(2)]
    for i in range(24):
        bits = [v ^ (randbelow(5 if family == 'independent-spells' else 2) == 0) for v in bits]
        valid.append(bits)
    draws = [[randbelow(2**48), randbelow(2**48)] for _ in valid]
    for sign in (1,-1):
        spec['cases'].append(dict(family=family, key=token_hex(8), draws=draws, valid=[v[::sign] for v in valid]))
with (here/'stress.json').open('x') as out:
    json.dump(spec, out, indent=2)
print(hashlib.sha256((here/'stress.json').read_bytes()).hexdigest())

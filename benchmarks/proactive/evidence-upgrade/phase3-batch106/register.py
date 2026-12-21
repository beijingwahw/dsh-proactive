"""Freeze the paired inputs and shared exogenous draws before running a policy."""
import hashlib
import json
from pathlib import Path
from secrets import randbelow, token_hex


def register():
    design = {
        'classification': 'controlled file mechanisms, simulated task clock, real file operations',
        'train': 8, 'evaluate': 16, 'budget': {
            'reads': 4, 'actions': 24, 'tokens': 0, 'cpuMs': 30000, 'wallMs': 60000, 'credits': 64,
        },
        'halfLifeTasks': 8,
        'primary': 'sum of evaluation net credits over all eight fixed paths',
        'gates': ['discount', 'discount-reserve', 'greedy', 'frozen', 'reset', 'shuffled', 'static', 'static-early', 'no-query'],
        'candidate': 'switch-reserve',
        'costs': {'success': 10, 'plan': .2, 'logicalWait': .1, 'action': 1, 'verify': .4,
                  'miss': .5, 'read': .4, 'cpuMs': .001, 'wallMs': .0001},
        'decision': 'Research only. Report every contrast. No population claim or automatic promotion.',
        'cases': [],
    }
    for family in ('persistent', 'alternating', 'breaks', 'unpredictable'):
        flips = {randbelow(4) + 2, randbelow(4) + 8, randbelow(3) + 13}
        bit = 0
        path = []
        for i in range(24):
            if family == 'alternating' or (family == 'breaks' and i-8 in flips):
                bit ^= 1
            if family == 'unpredictable':
                bit = randbelow(2)
            path.append(bit)
        draws = [[randbelow(2**48), randbelow(2**48)] for _ in path]
        for sign in (0, 1):
            design['cases'].append({'key': token_hex(8), 'family': family,
                                    'valid': [n ^ sign for n in path], 'draws': draws})
    output = Path(__file__).with_name('protocol.json')
    with output.open('x', encoding='utf8') as handle:
        json.dump(design, handle, indent=2)
    print(hashlib.sha256(output.read_bytes()).hexdigest())


if __name__ == '__main__':
    register()

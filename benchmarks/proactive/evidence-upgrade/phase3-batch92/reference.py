"""Independent estimator. Fit conditional success counts from adjacent paid facts for each consumer."""
from collections import defaultdict

SKIP = '@skip'


def transported(source, upstream, arm, classify):
    if arm == 'bit':
        return source['hit']
    return int(classify(source['declaration'], upstream) == 'excluded')


def reference_plan(w, history, arm, price, ordinal, classify):
    names = sorted(c['name'] for c in w['candidates'])
    static = arm in ('always', 'never')
    eligible = [] if static or arm == 'reset' else [
        r for r in history if arm not in ('frozen', 'frequency') or not r['eval']]
    sources = list(eligible)
    if arm == 'shuffled':
        start = next((i for i,r in enumerate(eligible) if r['eval']), len(eligible))
        for j in range(start, len(eligible)-3, 4):
            sources[j:j+4] = reversed(eligible[j:j+4])
    examples = defaultdict(list)
    for slot, source in zip(eligible, sources, strict=True):
        examples[slot['name']].append((slot, source))
    observations = defaultdict(list)
    if arm != 'frequency':
        for seq in examples.values():
            for (_, past), (slot, verified) in zip(seq, seq[1:]):
                key = transported(past, slot['upstream'], arm, classify)
                observations[key].append(verified['hit'])
    predictions, local = {SKIP:0}, {}
    refs = lambda pairs: [[a['id'], b['id']] for a,b in pairs]
    for name in names:
        seq = examples[name]
        if static:
            predictions[name] = None
        elif arm == 'frequency':
            predictions[name] = (1+sum(b['hit'] for _,b in seq))/(2+len(seq))
            local[name] = refs(seq)
        elif seq:
            s = transported(seq[-1][1], w['version'], arm, classify)
            outcomes = observations[s]
            predictions[name] = (1+s+sum(outcomes))/(3+len(outcomes))
            local[name] = refs(seq[-1:])
        else:
            predictions[name] = (1+sum(b['hit'] for b in sources))/(2+len(sources))
            local[name] = []
    if not w['evaluation']:
        choice = min(names, key=lambda n:(sum(r['name']==n for r in history), n))
        reason = 'training'
    elif static:
        choice, reason = (names[0] if arm == 'always' else SKIP), 'static'
    else:
        best = names[0]
        for n in names:
            if predictions[n] > predictions[best]+1e-12:
                best = n
        choice, reason = (best, 'positive-margin') if predictions[best]>price+1e-12 else (SKIP, 'price')
    return choice, reason, predictions, refs(zip(eligible,sources)), local

"""Freeze the extra horizon comparison after the two-step prior check."""
from fit import HERE,sha
from margin import offer
import json

s=json.loads((HERE/'protocol.json').read_bytes())
result=dict(protocol=sha((HERE/'protocol.json').read_bytes()),
    reason='At the symmetric prior even the best two-successor offer is below cost. No evaluation trajectories or test outcomes reviewed. Preserve registered primary.',
    priorGross=[10.5*sum(row) for row in offer((.5,.5),16,False)],
    arms=s['arms']+['long','longmasked'],
    method='Independent static latent classes and greedy epsilon actions as before. Approximate all remaining no-read continuation values on a 65x65 equally spaced posterior grid with linear interpolation on each axis. Integrate each immediate paid or free label exactly. Compare spending now to never buying. No optimal stopping or performance guarantee.',
    check='Secondary distinct test vs longmasked, passive, first, short and static. Report later net, both orders, deletion of each block, prior Brier and actual execution costs. No primary substitution and no promotion.')
with (HERE/'horizon.json').open('x') as f:json.dump(result,f,indent=2)

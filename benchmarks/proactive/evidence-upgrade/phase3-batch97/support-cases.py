"""Compare the public support bound with exhaustive sets of admissible windows."""
from itertools import combinations
from pathlib import Path
import runpy

module=runpy.run_path(str(Path(__file__).with_name('support.py')))
week=module['WEEK']
support=module['support']


def brute(rows,cutoff,end):
    offered=[r for r in rows if r['offered']]
    candidates=[r for i,r in enumerate(offered) if cutoff<r['at']<=end-12*week and
                any(p['upstreamMajor']<r['upstreamMajor'] for p in offered[:i])]
    for size in reversed(range(len(candidates)+1)):
        for subset in combinations(candidates,size):
            if all(b['at']>a['at']+12*week and b['upstreamMajor']>a['upstreamMajor'] for a,b in zip(subset,subset[1:])):
                return size
    return 0


for step in [4,8,15,30]:
    for cutoff in [0,7*week,20*week]:
        rows=[dict(at=i*week,upstreamMajor=i//step,offered=int(i%4==0)) for i in range(60)]
        assert support(rows,cutoff,59*week)['optimisticNonoverlapUpperBound']==brute(rows,cutoff,59*week)
try:
    support([dict(at=0,upstreamMajor=1,offered=1,hit=1)],0,20*week)
except ValueError:
    pass
else:
    raise AssertionError('support accepted hidden outcome')
print('passed: 12 exhausted calendars and rejection of outcome-bearing rows')

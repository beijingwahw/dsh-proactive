"""A mislabeled recording must fail when its stored planning costs differ."""
import importlib.util
import json
from pathlib import Path

here=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('price_score',here/'score-prices.py')
scoring=importlib.util.module_from_spec(spec)
spec.loader.exec_module(scoring)
core,study,protocol=scoring.core,scoring.study,scoring.spec
core.binding=core.sha((here/'binding.json').read_bytes())
failures=0
for batch in protocol['sourceBatches']:
    core.here=here.parent/('phase3-batch'+str(batch))
    panels=json.loads((core.here/'protocol.json').read_bytes())['panels']
    for panel in panels:
        frames=core.frames_for(panel)
        for price,other in [(0.5,2),(2,0.5)]:
            for arm in ('yield','public','shuffled','frozen'):
                name=f"{batch}-{panel['id']}-{price}-{arm}.json.gz"
                run=core.unpack(here/'runs'/name)
                # Change the price label while keeping the actual receipts and files.
                run['price']=other
                study.protocol['coldPremium']=other
                try:
                    study.score(run,panel,arm,frames)
                except AssertionError:
                    failures+=1
                else:
                    raise AssertionError('accepted wrong-price plan '+name)
assert failures==64
print(failures,'wrong-price trajectories rejected from receipt semantics')

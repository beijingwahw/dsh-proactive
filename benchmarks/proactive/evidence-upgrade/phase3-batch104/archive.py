"""Use the same upstream calendar and archive reader under the independently fixed panel."""
import json
from pathlib import Path
import runpy
import sys

here=Path(__file__).resolve().parent
common=runpy.run_path(str(here.parent/'phase3-batch101/corpus.py'))
raw=(here/'protocol.json').read_bytes()
assert common['cal']['sha'](raw)=='6bccc3fe915897e2aad96e031a5da0caa3b886fc1f3919a3899321eb73e51f8d'
study=json.loads(raw)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    if sys.argv[1:]==['--audit']:
        print('Verified archives',common['audit'](True,here,study))
    elif sys.argv[1:] in ([],['--preflight']):
        from preflight import evaluate
        index=common['metadata'](here,study)
        calendar=common['streams_from']({n:[(t,v) for t,v,_,_ in rows] for n,rows in index.items()},study)
        print(json.dumps(evaluate(calendar,common['split']),indent=2),flush=True)
        if not sys.argv[1:]: common['collect'](here,study)
    else: raise ValueError('usage: archive.py [--preflight|--audit]')

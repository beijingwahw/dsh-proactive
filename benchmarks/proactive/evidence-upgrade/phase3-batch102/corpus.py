"""Use the same upstream calendar and archive reader under the independently fixed panel."""
import json
from pathlib import Path
import runpy
import sys

here=Path(__file__).resolve().parent
common=runpy.run_path(str(here.parent/'phase3-batch101/corpus.py'))
raw=(here/'protocol.json').read_bytes()
assert common['cal']['sha'](raw)=='6bcd330acc63760880b70d0b5d1f201b79b463fe5d92550b7783862feec3dd6c'
study=json.loads(raw)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    if '--audit' in sys.argv: print('Verified archives',common['audit'](True,here,study))
    else: common['collect'](here,study)

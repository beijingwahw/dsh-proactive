"""Audit trajectories before comparing locally different receipt and attempt identities."""
import json
import sys
from pathlib import Path
from grade import here, evaluate, sha


def compare(a,b):
    left,sa=evaluate(a,'primary'); right,sb=evaluate(b,'primary')
    assert sa==sb
    counts={}
    for arm,providers in sa.items():
        n=sum(len(rows) for rows in providers.values())
        paid=sum(r[1]!='@skip' for rows in providers.values() for r in rows)
        counts[arm]=dict(windows=n,grants=paid,trajectoryDigest=sha(json.dumps(providers,sort_keys=True).encode()))
    assert left['comparison']==right['comparison'] and left['controls']==right['controls']
    return counts


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(compare(*(map(Path,sys.argv[1:]) if len(sys.argv)>1 else (here/'primary',here/'node22'))),indent=2))

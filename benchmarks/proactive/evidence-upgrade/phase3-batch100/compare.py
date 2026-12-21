"""Compare semantic trajectories after independently resolving each run's local receipts."""
import gzip
import json
from pathlib import Path
import sqlite3
import sys

from grade import audit_receipts, simulate


def signatures(root,arm):
    mode='evidence' if arm=='resumed' else arm
    receipts,metrics=audit_receipts(root/arm,mode)
    for p in metrics: simulate(p,mode,'full',{at:v for (provider,at),v in receipts.items() if p==provider})
    locations={r['id']:key for key,r in receipts.items()}
    db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/arm/'ledger.sqlite.gz').read_bytes()))
        grants={locations[rid]:(seq,operation,raw,failure) for rid,seq,operation,raw,failure in
                db.execute('SELECT decision,seq,operation,bytes,failure FROM grants')}
    finally: db.close()
    for r in receipts.values():
        r.pop('id'); r.pop('at')
        contract=r['context']['allocation']
        contract['sources']=[locations[ref] for ref in contract['sources']]
    return receipts,grants


def compare(a,b):
    result={}
    for arm in ('arrival','opportunity','evidence','resumed'):
        first=signatures(a,arm)
        assert first==signatures(b,arm),arm
        result[arm]=dict(decisions=len(first[0]),grants=len(first[1]))
    return result


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(compare(*map(Path,sys.argv[1:])),indent=2))

"""Check semantic equivalence of independently executed Cordis runs across node releases."""
import json
import gzip
import sqlite3
import sys
from pathlib import Path
from hashlib import sha256


def rows(folder):
    db=sqlite3.connect(':memory:')
    db.row_factory=sqlite3.Row
    db.deserialize(gzip.decompress((folder/'ledger.sqlite.gz').read_bytes()))
    lines=[json.loads(line) for line in gzip.open(folder/'acks.jsonl.gz')]
    acks={(r['provider'],r['at']):r['ack'] for r in lines}
    assert len(acks)==len(lines)
    out={}
    for row in db.execute('SELECT tenant,provider,at,receipt FROM decisions'):
        original=row['receipt']
        d=json.loads(original)
        ack=acks[row['provider'],row['at']]
        assert ack['digest']==sha256(original.encode()).hexdigest()
        g=db.execute('SELECT seq,operation,attempt,bytes,failure FROM grants WHERE decision=?',(d.pop('id'),)).fetchone()
        assert isinstance(d.pop('at'),int)
        result=None if g is None else (g['seq'],g['operation'],g['bytes'],g['failure'])
        key=(row['tenant'],row['provider'],row['at'])
        out[key]=(d,result,{k:v for k,v in ack.items() if k not in ('digest','__privacy')})
    db.close()
    assert len(out)==len(acks)
    return out


def compare(first,second):
    counts={}
    for arm in ('priced','probe','resumed'):
        a,b=rows(first/arm),rows(second/arm)
        assert a.keys()==b.keys(),arm
        for key in a: assert a[key]==b[key],(arm,key)
        counts[arm]=dict(matchedWindows=len(a),matchedChargedGrants=sum(v[1] is not None for v in a.values()))
    return counts


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    a,b=map(Path,sys.argv[1:])
    print(json.dumps(compare(a,b),indent=2))

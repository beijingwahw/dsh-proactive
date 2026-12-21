"""A coherent receipt digest, a claimed success, and a copied body must each fail on their own."""
import gzip
import hashlib
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile

here = Path(__file__).resolve().parent
grade = runpy.run_path(str(here/'grade.py'))['grade']


def reject(case):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        db = sqlite3.connect(':memory:')
        db.deserialize(gzip.decompress((here/'resumed/ledger.sqlite.gz').read_bytes()))
        acks = [json.loads(line) for line in gzip.open(here/'resumed/acks.jsonl.gz')]
        r = acks[0]
        receipt, = db.execute('SELECT receipt FROM decisions WHERE at=? AND provider=?',(r['at'],r['provider'])).fetchone()
        d = json.loads(receipt)
        if case=='forecast':
            d['predictions'][d['chosenModel']] = .99
            raw = json.dumps(d,separators=(',',':'))
            db.execute('UPDATE decisions SET receipt=? WHERE id=?',(raw,d['id']))
            r['ack']['digest'] = hashlib.sha256(raw.encode()).hexdigest()
        elif case=='success':
            r['ack']['declarationStatus'] = 'excluded'
        elif case=='body':
            db.execute('UPDATE grants SET bytes=? WHERE decision=?',(b'{}',d['id']))
        db.commit()
        (root/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
        db.close()
        (root/'acks.jsonl.gz').write_bytes(gzip.compress('\n'.join(map(json.dumps,acks)).encode()))
        try:
            grade(root)
        except AssertionError:
            return
        raise AssertionError('scorer accepted '+case)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    for case in ('forecast','success','body'):
        reject(case)
    print('passed: coherent altered forecast, false success and replaced manifest rejected')

"""A self-consistent altered forecast and an unearned outcome must both be rejected."""
import gzip
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
from grade import here, audit_receipts, simulate, sha


def reject(kind):
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        for name in ('ledger.sqlite.gz','acks.jsonl.gz'): shutil.copyfile(here/'evidence'/name,root/name)
        acks=[json.loads(line) for line in gzip.open(root/'acks.jsonl.gz')]
        row=next(r for r in acks if r['ack']['declarationStatus']=='unsupported')
        if kind=='unearned':
            row['ack'].update(declarationStatus='excluded',evidenceKind='tool-completed')
        else:
            db=sqlite3.connect(':memory:')
            try:
                db.deserialize(gzip.decompress((root/'ledger.sqlite.gz').read_bytes()))
                rid,raw=db.execute('SELECT id,receipt FROM decisions WHERE provider=? AND at=?',(row['provider'],row['at'])).fetchone()
                d=json.loads(raw); n=row['ack']['choice']
                d['predictions'][n]=.123456
                altered=json.dumps(d,separators=(',',':'))
                db.execute('UPDATE decisions SET receipt=? WHERE id=?',(altered,rid)); db.commit()
                (root/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
                row['ack']['digest']=sha(altered.encode())
            finally: db.close()
        with gzip.open(root/'acks.jsonl.gz','wt',encoding='utf8') as f:
            for ack in acks: f.write(json.dumps(ack)+'\n')
        try:
            receipts,metrics=audit_receipts(root,'evidence')
            for p in metrics: simulate(p,'evidence','full',{at:d for (provider,at),d in receipts.items() if provider==p})
        except AssertionError: return
        raise RuntimeError('grader accepted corruption '+kind)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    reject('unearned'); reject('forecast')
    print('passed forged goal and changed forecast with matching acknowledgment digest')

"""Reject state substitutions even under a fresh acknowledgement digest."""
from contextlib import closing
import gzip
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
from grade_study import base, check, development, here, plan


def exercise():
    src = here/'development/active'
    data = base.read_corpus(development)
    for field, expected in [('receipt','posterior source'),('calendar','recurrence prefix')]:
        with closing(sqlite3.connect(':memory:')) as db, tempfile.TemporaryDirectory() as tmp:
            db.deserialize(gzip.decompress((src/'ledger.sqlite.gz').read_bytes()))
            acks = [json.loads(line) for line in gzip.open(src/'acks.jsonl.gz')]
            p = '@sentry/core'
            future = db.execute('SELECT d.id FROM decisions d JOIN grants g ON g.decision=d.id WHERE provider=? ORDER BY at DESC LIMIT 1',(p,)).fetchone()[0]
            for rid,at,raw in db.execute('SELECT id,at,receipt FROM decisions WHERE provider=? ORDER BY at',(p,)):
                d = json.loads(raw)
                sources = next((item['sources'] for item in d['context']['lag']['candidates'].values() if item['sources']),None)
                if sources and rid != future:
                    break
            assert sources and rid != future and future not in sources
            if field == 'receipt':
                sources[-1] = future
            else:
                d['context']['information']['matchedWeeks'] += 1
            raw = json.dumps(d,separators=(',',':'))
            db.execute('UPDATE decisions SET receipt=? WHERE id=?',(raw,rid))
            db.commit()
            ack = next(m['ack'] for m in acks if m['provider'] == p and m['at'] == at)
            ack['digest'] = base.sha(raw.encode())
            out = Path(tmp)/'active'
            out.mkdir()
            (out/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
            (out/'acks.jsonl.gz').write_bytes(gzip.compress(('\n'.join(map(json.dumps,acks))+'\n').encode()))
            try:
                base.audit(out.parent,data,'active',mode='delivery-lag-info',planner=plan,decision_check=check)
            except AssertionError as error:
                assert expected in str(error),repr(error)
            else:
                raise AssertionError('rehashed corruption accepted')
    first = min(acks,key=lambda m:m['at'])
    with closing(sqlite3.connect(':memory:')) as db:
        db.deserialize(gzip.decompress((src/'ledger.sqlite.gz').read_bytes()))
        d = json.loads(db.execute('SELECT receipt FROM decisions WHERE provider=? AND at=?',(first['provider'],first['at'])).fetchone()[0])
    d.pop('behaviorProbabilities')
    grade = runpy.run_path(str(here.parent/'phase3-batch101/log-support.py'))['evaluate_provider']
    result = grade([d],{},target_plan=lambda w,rows,past:plan(w,rows,past,'delivery-lag-info'))
    assert result['terminalWeight'] is None and result['exactLoggedEvaluationNet'] is None
    assert result['firstUnsupported']['reason'] == 'unknown-propensity'


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    exercise()
    print('passed future paid receipt, incorrect recurrence with unchanged bids, and missing propensity')

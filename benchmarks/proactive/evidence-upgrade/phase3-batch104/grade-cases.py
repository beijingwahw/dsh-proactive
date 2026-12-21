"""A rehashed decision must still bind the actual structure witness and the first commitment."""
from contextlib import closing
import gzip
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
from study import base,check,here,plan,previous


def exercise():
    arm = 'pin-probe'
    src = here/'development'/arm
    data = base.read_corpus(previous)
    for mutation,reason in [('pin','pin transport source'),('discovery','first commitment')]:
        with closing(sqlite3.connect(':memory:')) as db,tempfile.TemporaryDirectory() as folder:
            db.deserialize(gzip.decompress((src/'ledger.sqlite.gz').read_bytes()))
            acks = [json.loads(line) for line in gzip.open(src/'acks.jsonl.gz')]
            for rid,at,raw in db.execute('SELECT id,at,receipt FROM decisions ORDER BY at'):
                d = json.loads(raw)
                ctx = d['context']
                witnessed = [(n,v) for n,v in ctx['pin']['candidates'].items() if v['weight']>0]
                if witnessed:
                    break
            assert witnessed
            name,item = witnessed[0]
            if mutation == 'pin':
                item['sources'][0][0] = rid
            else:
                assert ctx['discovery']['firstChoices'][name]
                ctx['discovery']['firstChoices'][name] = None
            raw = json.dumps(d,separators=(',',':'))
            db.execute('UPDATE decisions SET receipt=? WHERE id=?',(raw,rid))
            db.commit()
            next(m for m in acks if m['at']==at and m['provider']==ctx['provider'])['ack']['digest'] = base.sha(raw.encode())
            out = Path(folder)/arm
            out.mkdir()
            (out/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
            (out/'acks.jsonl.gz').write_bytes(gzip.compress(('\n'.join(map(json.dumps,acks))+'\n').encode()))
            try:
                base.audit(out.parent,data,arm,mode='delivery-pin-probe',planner=plan,decision_check=check)
            except AssertionError as error:
                assert reason in str(error),repr(error)
            else:
                raise AssertionError('accepted corruption: '+mutation)
    first = json.loads(db_raw(src))
    first.pop('behaviorProbabilities')
    evaluate = runpy.run_path(str(here.parent/'phase3-batch101/log-support.py'))['evaluate_provider']
    missing = evaluate([first],{},target_plan=lambda w,rows,past:plan(w,rows,past,'delivery-pin-probe'))
    assert missing['terminalWeight'] is None and missing['exactLoggedEvaluationNet'] is None


def db_raw(source):
    with closing(sqlite3.connect(':memory:')) as db:
        db.deserialize(gzip.decompress((source/'ledger.sqlite.gz').read_bytes()))
        return db.execute('SELECT receipt FROM decisions ORDER BY at LIMIT 1').fetchone()[0]

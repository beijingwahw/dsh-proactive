"""A leaked future receipt, a wrong stage and an unknown propensity must remain detectable."""
import gzip
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
from grade import here,read_corpus,audit,sha


def exercise():
    source=here/'primary/learned'
    data=read_corpus(here)
    for mutation in ('stage','future-source'):
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)/'learned';target.mkdir()
            msgs=[json.loads(x) for x in gzip.open(source/'acks.jsonl.gz')]
            db=sqlite3.connect(':memory:')
            try:
                db.deserialize(gzip.decompress((source/'ledger.sqlite.gz').read_bytes()))
                provider='@babel/parser'; rows=list(db.execute('SELECT id,at,receipt FROM decisions WHERE provider=? ORDER BY at',(provider,)))
                rid,at,raw=next((rid,at,raw) for rid,at,raw in rows if json.loads(raw)['context']['delivery']['retrieval']['sources'])
                d=json.loads(raw);st=d['context']['delivery']
                if mutation=='stage':
                    # Change both factors without changing any joint forecast.
                    prob=st['retrieval']['probability']; st['retrieval']['probability']=1.
                    for r in st['candidates'].values(): r['probability']*=prob
                else: st['retrieval']['sources'][0]=rows[-1][0]
                raw=json.dumps(d,separators=(',',':'));db.execute('UPDATE decisions SET receipt=? WHERE id=?',(raw,rid));db.commit()
                next(m for m in msgs if m['provider']==provider and m['at']==at)['ack']['digest']=sha(raw.encode())
                (target/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
                (target/'acks.jsonl.gz').write_bytes(gzip.compress(('\n'.join(map(json.dumps,msgs))+'\n').encode()))
            finally: db.close()
            try: audit(target.parent,data,'learned')
            except AssertionError: pass
            else: raise AssertionError('corrupted stage forecast accepted: '+mutation)
    support=runpy.run_path(str(here/'log-support.py'))['evaluate_provider']
    with sqlite3.connect(':memory:') as db:
        db.deserialize(gzip.decompress((source/'ledger.sqlite.gz').read_bytes()))
        d=json.loads(db.execute('SELECT receipt FROM decisions ORDER BY at LIMIT 1').fetchone()[0])
    d['behaviorProbabilities']=None
    result=support([d],{})
    assert result['firstUnsupported']['reason']=='unknown-propensity' and result['terminalWeight'] is None
    assert result['exactLoggedEvaluationNet'] is None


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    exercise(); print('passed separate stage forecasts, future evidence and missing behavior probabilities')

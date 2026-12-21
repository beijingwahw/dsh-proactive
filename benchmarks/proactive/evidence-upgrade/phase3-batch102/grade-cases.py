"""A real paid receipt for the wrong line can pass a digest check."""
from contextlib import closing
import gzip
import json
from pathlib import Path
import sqlite3
import tempfile
from diagnostics import log_only, target_plan
from score import base, check_scope, here, line, plan


def exercise():
    arm = 'rotation-scope'
    source = here/'primary'/arm
    data = base.read_corpus(here)
    with closing(sqlite3.connect(':memory:')) as db, tempfile.TemporaryDirectory() as tmp:
        db.deserialize(gzip.decompress((source/'ledger.sqlite.gz').read_bytes()))
        paid = {}
        for rid, at, raw in db.execute('SELECT id,at,receipt FROM decisions WHERE provider=? ORDER BY at', ('@sentry/core',)):
            d = json.loads(raw)
            ctx = d['context']
            replaced = False
            for ref in ctx['candidates']:
                name = ref['name']
                source_id = ctx['scope']['sources'][name]
                wrong = next((key for key, version in paid.get(name, []) if line(version) != line(ref['version'])), None)
                if source_id and wrong and at > base.split:
                    assert wrong != source_id
                    ctx['scope']['sources'][name] = wrong
                    replaced = True
                    break
            if replaced:
                break
            chosen = d['chosenModel']
            if chosen != base.skip:
                ref = next(ref for ref in ctx['candidates'] if ref['name'] == chosen)
                assert db.execute('SELECT bytes FROM grants WHERE decision=?', (rid,)).fetchone()[0]
                paid.setdefault(chosen, []).append((rid, ref['version']))
        assert replaced, 'fixture needs two paid maintenance lines'
        raw = json.dumps(d, separators=(',', ':'))
        db.execute('UPDATE decisions SET receipt=? WHERE id=?', (raw, rid))
        db.commit()
        acks = [json.loads(row) for row in gzip.open(source/'acks.jsonl.gz')]
        msg = next(m for m in acks if m['provider'] == ctx['provider'] and m['at'] == at)
        msg['ack']['digest'] = base.sha(raw.encode())
        out = Path(tmp)/arm
        out.mkdir()
        (out/'acks.jsonl.gz').write_bytes(gzip.compress(('\n'.join(map(json.dumps, acks))+'\n').encode()))
        (out/'ledger.sqlite.gz').write_bytes(gzip.compress(db.serialize()))
        try:
            base.audit(out.parent, data, arm, mode='delivery-major', planner=plan, calibrated=True, decision_check=check_scope)
        except AssertionError as error:
            assert 'verified purchase prefix' in str(error)
        else:
            raise AssertionError('accepted a paid receipt from another maintenance line')
        first = json.loads(db.execute('SELECT receipt FROM decisions ORDER BY at LIMIT 1').fetchone()[0])
        first.pop('behaviorProbabilities')
        unsupported = log_only['evaluate_provider']([first], {}, target_plan=target_plan)
        assert unsupported['firstUnsupported']['reason'] == 'unknown-propensity'
        assert unsupported['terminalWeight'] is None and unsupported['exactLoggedEvaluationNet'] is None
        first['behaviorProbabilities'] = {n: n == first['chosenModel'] for n in first['candidates']}
        assert log_only['evaluate_provider']([first], {}, target_plan=target_plan)['terminalWeight'] is None


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    exercise()
    print('passed wrong-line receipt with updated digest and missing behavior probabilities')

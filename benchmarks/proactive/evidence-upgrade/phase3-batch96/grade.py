"""Independently grade original Cordis decisions, local grants and gateway acknowledgements."""
import base64
import gzip
import hashlib
import json
import math
from pathlib import Path
import runpy
import sqlite3
import sys

here = Path(__file__).resolve().parent
src = here.parent / 'phase3-batch95'
sha = lambda raw: hashlib.sha256(raw).hexdigest()
inputs = (src / 'inputs.json.gz').read_bytes()
assert sha(inputs) == 'b124be022cf02ec2bf740cf61b00d8b5c219a0f9e9b7bcdde9b9bedc49725298'
data = json.loads(gzip.decompress(inputs))
reference = runpy.run_path(str(here.parent / 'phase3-batch92/reference.py'))['reference_plan']
truth = runpy.run_path(str(here.parent / 'phase3-batch80/score.py'))['truth']
cutoff = 1704585600000
tenant = 'replication'
price = 0.25


def classify(declaration, upstream):
    result = truth(declaration, upstream)
    if result is None:
        return 'absent' if declaration is None else 'unsupported'
    return 'allowed' if result else 'excluded'


def digest_key(parts):
    return sha(json.dumps(parts, separators=(',', ':')).encode())


def grade(root, priced=False, *, dataset=None, policy_version='transported-release-review.v1/range', adapt=None):
    corpus = data if dataset is None else dataset
    db = sqlite3.connect(':memory:')
    db.row_factory = sqlite3.Row
    db.deserialize(gzip.decompress((root/'ledger.sqlite.gz').read_bytes()))
    ack_rows = [json.loads(line) for line in gzip.open(root/'acks.jsonl.gz')]
    acks = {(r['provider'], r['at']): r for r in ack_rows}
    metrics, signature = {}, []
    grants = decisions = 0
    attempts = set()
    for provider, windows in corpus['streams'].items():
        history = []
        cursor = 0
        series = {}
        for w in windows:
            if not w['candidates']:
                continue
            at, upstream = w['at'], w['version']
            after_cutoff = at > cutoff
            evaluation = priced or after_cutoff
            row = db.execute('SELECT * FROM decisions WHERE tenant=? AND provider=? AND at=?', (tenant,provider,at)).fetchone()
            decisions += 1
            d = json.loads(row['receipt'])
            ack = acks[provider,at]['ack']
            assert ack['digest'] == sha(row['receipt'].encode())
            assert row['id'] == d['id'] and d['nodeId'] == 'review1.'+digest_key([tenant,provider,at])
            c = d['context']
            refs = [dict(name=n,version=v,digest=corpus['members'][n+'@'+v]['digest']) for n,v in w['candidates']]
            assert (c['tenant'],c['provider'],c['at'],c['upstream'],c['candidates']) == (tenant,provider,at,upstream,refs)
            assert c['evidenceCursor'] == cursor and c['price'] == price and c['evaluation'] == evaluation
            assert d['budget'] == dict(tokens=0,cost=price,wallClockMs=None)
            assert d['policyVersion'] == policy_version
            names = [r['name'] for r in refs]+['@skip']
            choice,reason,forecast,*_ = reference(dict(candidates=refs,version=upstream,evaluation=evaluation),history,'range',price,0,classify)
            if adapt is not None:
                choice,reason = adapt(c,history,choice,reason,forecast)
            assert d['predictions'] == forecast and d['candidates'] == names
            assert d['chosenModel'] == ack['choice'] == choice and c['reason'] == reason
            assert d['behaviorProbabilities'] == {n:int(n==choice) for n in names}
            m = series.setdefault('evaluation' if after_cutoff else 'training',dict(windows=0,reads=0,excluded=0,cost=0,net=0,
                skipWithAvailableExclusion=0,forecastCount=0,squaredError=0,reasoningMs=0,readMs=0,gatewayWallMs=0))
            m['windows'] += 1
            m['reasoningMs'] += row['elapsed']
            m['gatewayWallMs'] += acks[provider,at]['wallMs']
            g = db.execute('SELECT * FROM grants WHERE decision=?',(d['id'],)).fetchone()
            available_hit = False
            for ref in refs:
                n,v = ref['name'],ref['version']
                raw = base64.b64decode(corpus['members'][n+'@'+v]['bytes'],validate=True)
                manifest = json.loads(raw)
                assert sha(raw)==ref['digest'] and (manifest['name'],manifest['version'])==(n,v)
                decl = manifest.get('dependencies',{}).get(provider)
                status = classify(decl,upstream)
                hit = int(status=='excluded')
                available_hit |= bool(hit)
                m['squaredError'] += (forecast[n]-hit)**2
                m['forecastCount'] += 1
                if n != choice:
                    continue
                assert g and g['bytes']==raw and g['failure'] is None and g['seq']>cursor
                assert ack['evidenceKind']=='tool-completed' and ack['declarationStatus']==status and ack['projection']=='recorded'
                assert g['operation']=='op1.'+digest_key([tenant,d['nodeId'],'read/'+n+'@'+v])
                assert g['attempt'].startswith('attempt.') and g['attempt'] not in attempts
                attempts.add(g['attempt'])
                cursor=g['seq']
                history.append(dict(id=d['id'],name=n,upstream=upstream,hit=hit,declaration=decl,eval=evaluation))
                grants += 1
                m['reads'] += 1
                m['excluded'] += hit
                m['cost'] += price
                m['net'] += hit-price
                m['readMs'] += g['elapsed']
            if choice=='@skip':
                m['skipWithAvailableExclusion'] += int(available_hit)
                assert g is None and ack['declarationStatus'] is None and ack['evidenceKind']=='not-executed' and ack['projection']=='not-required'
            signature.append((provider,at,choice,forecast,ack['declarationStatus']))
        for m in series.values():
            m['brier'] = m.pop('squaredError') / m['forecastCount']
            assert all(math.isfinite(v) and v>=0 for v in (m['reasoningMs'],m['readMs'],m['gatewayWallMs']))
        metrics[provider]=series
    assert decisions==len(acks)==len(ack_rows)==db.execute('SELECT count(*) FROM decisions').fetchone()[0]
    assert grants==db.execute('SELECT count(*) FROM grants').fetchone()[0]
    db.close()
    return metrics,signature


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    base = Path(sys.argv[1]) if len(sys.argv)>1 else here
    resumed,s1 = grade(base/'resumed')
    continuous,s2 = grade(base/'continuous')
    assert s1==s2
    priced,_ = grade(base/'priced',priced=True)
    comparison = {}
    for provider in resumed:
        total = lambda stream: sum(segment['net'] for segment in stream[provider].values())
        comparison[provider] = dict(fullCostRotation=total(resumed),pricedFromStart=total(priced),
            neverPurchase=0,increment=total(priced)-total(resumed))
    print(json.dumps(dict(decisionsPerRun=len(s1),restartMatched=len(s2),resumed=resumed,continuous=continuous,
        priced=priced,lifetimeComparison=comparison),indent=2))

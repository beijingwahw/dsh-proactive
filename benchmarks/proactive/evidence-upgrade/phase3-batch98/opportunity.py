"""Hindsight opportunity ceiling and decision sensitivity. Labels stay on the scoring side."""
from collections import Counter
import gzip
import json
from pathlib import Path
import sqlite3
import sys

from grade import here,module
from branches import declaration,price


def audit(root, paths=None):
    ref=module('grade')
    corpus=json.loads(gzip.decompress((here/'inputs.json.gz').read_bytes()))
    if paths is None: paths=json.loads(gzip.decompress((root/'branch-traces.json.gz').read_bytes()))
    db=sqlite3.connect(':memory:')
    db.deserialize(gzip.decompress((root/'probe/ledger.sqlite.gz').read_bytes()))
    out={}
    for provider,windows in corpus['streams'].items():
        sections={}
        for phase in ('training','evaluation'):
            counts=Counter()
            windows_with_hit=opportunities_taken=skipped_with_hit=bought_other=total=0
            for w in windows:
                if not w['candidates'] or (w['at']>ref.cutoff)!=(phase=='evaluation'): continue
                total+=1
                raw,=db.execute('SELECT receipt FROM decisions WHERE tenant=? AND provider=? AND at=?',
                                ('replication',provider,w['at'])).fetchone()
                chosen=json.loads(raw)['chosenModel']
                verdicts={}
                for name,_ in w['candidates']:
                    decl,_=declaration(corpus,provider,w,name)
                    verdicts[name]=ref.classify(decl,w['version'])
                counts.update(verdicts.values())
                if 'excluded' in verdicts.values():
                    windows_with_hit+=1
                    if chosen=='@skip': skipped_with_hit+=1
                    elif verdicts[chosen]=='excluded': opportunities_taken+=1
                    else: bought_other+=1
            assert windows_with_hit==opportunities_taken+bought_other+skipped_with_hit
            sections[phase]=dict(windows=total,offeredVerdicts=dict(counts),windowsWithAnyExclusion=windows_with_hit,
                achievableNetWithFreePerfectInformation=(1-price)*windows_with_hit,verifiedHits=opportunities_taken,
                skippedWithAvailableHit=skipped_with_hit,purchasedDifferentCandidateWithAvailableHit=bought_other)
        sensitivity=[]
        for event in paths[provider]:
            exposed,masked=(event['arms'][a]['decisions'] for a in ('exposed','masked'))
            changed_forecasts=changed_decisions=0
            max_shift=0
            for a,b in zip(exposed,masked,strict=True):
                x,y=a['decision'],b['decision']
                assert a['at']==b['at'] and x['candidates']==y['candidates']
                shift=max(abs(x['predictions'][n]-y['predictions'][n]) for n in x['candidates'])
                changed_forecasts+=int(shift>1e-12)
                changed_decisions+=int(x['chosen']!=y['chosen'])
                max_shift=max(max_shift,shift)
            sensitivity.append(dict(at=event['at'],origin=event['origin'],futureWindows=len(exposed),
                changedForecastWindows=changed_forecasts,changedChoiceWindows=changed_decisions,maxProbabilityShift=max_shift))
        out[provider]=dict(phases=sections,forecastSensitivity=sensitivity)
    db.close()
    return out


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(audit(Path(sys.argv[1]) if len(sys.argv)>1 else here),indent=2))

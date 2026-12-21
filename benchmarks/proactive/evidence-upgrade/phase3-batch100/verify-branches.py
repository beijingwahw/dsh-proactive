"""Deliver evidence only after the TypeScript actor commits each purchase."""
import gzip
import json
from pathlib import Path
import sqlite3
import subprocess
import sys

from grade import corpus, here, observe, period, skip


def verify(root):
    analysis=json.loads((root/'purchased-branches.json').read_bytes())
    db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/'evidence/ledger.sqlite.gz').read_bytes()))
        originals={(p,at):json.loads(raw) for p,at,raw in db.execute('SELECT provider,at,receipt FROM decisions')}
    finally: db.close()
    checks=0
    with subprocess.Popen(['node','--import','tsx',str(here/'branch-actor.mjs')],cwd=here.parents[3],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8') as process:
        def request(**message):
            process.stdin.write(json.dumps(message)+'\n'); process.stdin.flush()
            return json.loads(process.stdout.readline())
        try:
            for provider,summary in analysis.items():
                events={e['at']:e for e in summary['events']}
                past=[];facts=[]; windows=[w for w in corpus['streams'][provider] if w['candidates']]
                for i,w in enumerate(windows):
                    at=w['at']; d=originals[provider,at]; rid=d['id']; chosen=d['chosenModel']
                    if at in events:
                        event=events[at]
                        assert event['receipt']==rid and event['candidate']==chosen
                        for mode in ('visible','masked','wait'):
                            assert request(type='start',mode=mode,past=past,facts=facts)=={'ready':True}
                            path=event['paths'][mode]; total=0.
                            steps=[v for v in windows[i:] if period(v['at'])==period(at)]
                            assert len(steps)==1+len(path['trace'])
                            for j,v in enumerate(steps):
                                ticket=rid if j==0 else 'branch.'+str(v['at'])
                                act=request(type='choose',id=ticket,at=v['at'],version=v['version'],
                                            candidates=[dict(name=n,version=vers) for n,vers in v['candidates']])
                                if j==0:
                                    assert act['proposed']==chosen and act['predictions']==d['predictions']
                                    assert act['chosen']==(skip if mode=='wait' else chosen)
                                    assert act['available']==d['context']['allocation']['available']
                                else:
                                    expected=path['trace'][j-1]
                                    assert (v['at'],act['chosen'],act['predictions'],act['available'])==(
                                        expected['at'],expected['choice'],expected['predictions'],expected['available'])
                                net=0.
                                if act['chosen']!=skip:
                                    target=observe(provider,v,act['chosen'],ticket)
                                    net=target['hit']-.25
                                    if j or mode!='masked':
                                        assert request(type='settle',receipt=ticket,name=act['chosen'],range=target['declaration'])=={'status':target['status']}
                                assert net==(path['initial'] if j==0 else expected['net'])
                                total+=net
                            assert total==path['total']; checks+=1
                    if chosen!=skip:
                        label=observe(provider,w,chosen,rid)
                        if label['status']!='unsupported':
                            facts.append(dict(receipt=rid,consumer=chosen,upstream=w['version'],range=label['declaration']))
                    past.append(dict(at=at,id=rid,version=w['version'],chosen=chosen,predictions=d['predictions']))
        finally: process.stdin.close()
        assert process.wait(timeout=10)==0
    return checks


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print('verified TypeScript continuations:',verify(Path(sys.argv[1]) if len(sys.argv)>1 else here))

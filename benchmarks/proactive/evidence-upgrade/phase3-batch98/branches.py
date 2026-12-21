"""Run three continuations per eligible intervention. Only purchased declarations reach the actor."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys

from grade import here, module

week=604800000
price=.25


def send(actor,message):
    actor.stdin.write(json.dumps(message,separators=(',',':'))+'\n')
    actor.stdin.flush()
    line=actor.stdout.readline()
    if not line: raise RuntimeError('branch actor stopped')
    return json.loads(line)


def declaration(corpus,provider,window,name):
    version=next(v for n,v in window['candidates'] if n==name)
    ref=corpus['members'][name+'@'+version]
    raw=base64.b64decode(ref['bytes'],validate=True)
    assert hashlib.sha256(raw).hexdigest()==ref['digest']
    doc=json.loads(raw)
    assert (doc['name'],doc['version'])==(name,version)
    return doc.get('dependencies',{}).get(provider),ref['digest']


def trial(actor,ref,corpus,provider,label,prior,origin,index_at,windows,arm):
    visible=[*prior,label] if arm=='exposed' else list(prior)
    history=[dict(id=r['receipt'],name=r['consumer'],upstream=r['upstream'],declaration=r['range'],
                  eval=True,hit=int(ref.classify(r['range'],r['upstream'])=='excluded')) for r in visible]
    assert send(actor,dict(type='start',visible=visible))=={'ready':True}
    index_cost=0 if arm=='skipped' else price
    index_credit=int(ref.classify(label['range'],label['upstream'])=='excluded') if index_cost else 0
    results=[]
    net=0
    for w in windows:
        win=ref.window(w)
        decision_id='/'.join((origin,arm,str(w['at'])))
        choice,_,pred,*_=ref.plan(win,history,'range',price,0,ref.classify)
        names=[n for n,_ in w['candidates']]+['@skip']
        original=send(actor,dict(type='choose',window=dict(id=decision_id,version=w['version'],candidates=win['candidates'])))
        assert original==dict(id=decision_id,version=w['version'],candidates=names,chosen=choice,predictions=pred,budget=price,
                              behaviorProbabilities={n:int(n==choice) for n in names})
        # Only access the current chosen member after receiving and retaining this decision.
        row=dict(at=w['at'],decision=original,grant=None)
        results.append(row)
        if choice!='@skip':
            decl,digest=declaration(corpus,provider,w,choice)
            hit=int(ref.classify(decl,w['version'])=='excluded')
            assert send(actor,dict(type='settle',id=decision_id,consumer=choice,range=decl))=={'accepted':True}
            history.append(dict(id=decision_id,name=choice,upstream=w['version'],declaration=decl,eval=True,hit=hit))
            row['grant']=dict(receipt=decision_id,digest=digest,hit=hit,price=price)
            net+=hit-price
    return dict(arm=arm,sourceDecision=origin,indexAt=index_at,indexCost=index_cost,indexCredit=index_credit,
                visibleAtStart=[r['receipt'] for r in visible],futureNet=net,decisions=results)


def execute(root, *, dataset=here, control_receipt=None):
    ref=module('grade')
    corpus=json.loads(gzip.decompress((dataset/'inputs.json.gz').read_bytes()))
    ref.corpus=corpus
    db=sqlite3.connect(':memory:')
    db.deserialize(gzip.decompress((root/'probe/ledger.sqlite.gz').read_bytes()))
    all_events={}
    with subprocess.Popen(['node','--import','tsx',str(here/'branch-actor.mjs')],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,text=True,encoding='utf8',cwd=here.parents[3]) as actor:
        try:
            for provider,calendar in corpus['streams'].items():
                prior=[]
                out=[]
                for w in calendar:
                    if not w['candidates']: continue
                    raw,=db.execute('SELECT receipt FROM decisions WHERE tenant=? AND provider=? AND at=?',('replication',provider,w['at'])).fetchone()
                    decision=json.loads(raw)
                    name=decision['chosenModel']
                    if name=='@skip': continue
                    observed,=db.execute('SELECT bytes FROM grants WHERE decision=?',(decision['id'],)).fetchone()
                    decl,digest=declaration(corpus,provider,w,name)
                    assert hashlib.sha256(observed).hexdigest()==digest
                    label=dict(receipt=decision['id'],consumer=name,upstream=w['version'],range=decl)
                    complete=w['at']+12*week<=calendar[-1]['at']
                    eligible=w['at']>ref.cutoff if control_receipt is None else decision['id']==control_receipt
                    if eligible and complete and decision['context']['reason']=='major-change-probe':
                        future=[x for x in calendar if w['at']<x['at']<=w['at']+12*week and x['candidates']]
                        arms={arm:trial(actor,ref,corpus,provider,label,prior,decision['id'],w['at'],future,arm)
                              for arm in ('exposed','masked','skipped')}
                        out.append(dict(origin=decision['id'],at=w['at'],forecast=decision['predictions'][name],
                                        propensity=decision['behaviorProbabilities'][name],digest=digest,arms=arms))
                    prior.append(label)
                all_events[provider]=out
        finally: actor.stdin.close()
        if actor.wait()!=0: raise RuntimeError('branch actor failed')
    db.close()
    return all_events


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(execute(Path(sys.argv[1]) if len(sys.argv)>1 else here),separators=(',',':')))

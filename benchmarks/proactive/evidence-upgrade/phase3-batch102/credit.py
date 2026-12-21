"""Score four continuations per paid evaluation decision, using an actor without future labels."""
import gzip
import json
import sqlite3
import subprocess
from score import here,previous,base,reconstruct

week=604800000


def decide(actor,w,targets,observations,past):
    names=dict(w['candidates'])
    msg=dict(at=w['at'],upstream=w['version'],candidates=[dict(name=n,version=v) for n,v in names.items()],
        facts=[dict(receipt=r['id'],consumer=r['name'],consumerVersion=r['consumerVersion'],upstream=r['upstream'],
                    range=r['outcome']['declaration'],hit=r['outcome']['hit'],evaluation=r['at']>base.split) for r in targets if r['outcome']['usable']],
        observations=[dict(receipt=r['id'],consumer=r['name'],retrieved=r['outcome']['retrieved'],adjudicable=r['outcome']['usable']) for r in observations],
        past=[dict(id=r['id'],at=r['at'],version=r['version'],chosen=r['choice'],chosenVersion=r['chosenVersion'],predictions=r['predictions']) for r in past])
    actor.stdin.write(json.dumps(msg)+'\n');actor.stdin.flush()
    actual=json.loads(actor.stdout.readline())
    cond,scope=reconstruct(w,targets)
    c,_,f,dv,_,contract=base.plan(w,targets,past,'delivery-major',target_model=lambda *_:cond,delivery_rows=observations)
    assert actual==dict(choice=c,predictions=f,delivery=dv,available=contract['available'],scope=scope)
    return actual


def slot(w,c,rid,f):
    return dict(id=rid,at=w['at'],version=w['version'],choice=c,chosenVersion=dict(w['candidates']).get(c),predictions=f)


def purchase(data,p,w,c,rid):
    _,y=base.label(data,p,w,c)
    return dict(id=rid,at=w['at'],name=c,consumerVersion=dict(w['candidates'])[c],upstream=w['version'],outcome=y)


def replay(actor,data,p,windows,index,prior,facts,original):
    start=windows[index]['at'];end=start+8*week;branches={}
    for treatment in ('visible','deliveryOnly','masked','wait'):
        targets=list(facts);observations=list(facts);past=list(prior);trace=[];net=0.
        for j,w in enumerate(windows[index:]):
            if w['at']>end: break
            d=original[w['at']];step=decide(actor,w,targets,observations,past)
            same=j==0 or treatment=='visible'
            if same:
                assert (step['choice'],step['predictions'],step['scope'])==(d['chosenModel'],d['predictions'],d['context']['scope'])
            rid=d['id'] if same else 'branch.'+str(w['at'])
            c=base.skip if j==0 and treatment=='wait' else step['choice']
            gain=0.;status=None
            if c!=base.skip:
                row=purchase(data,p,w,c,rid);gain=row['outcome']['hit']-base.price;status=row['outcome']['status']
                if j or treatment=='visible': targets.append(row)
                if j or treatment in ('visible','deliveryOnly'): observations.append(row)
            past.append(slot(w,c,rid,step['predictions']));net+=gain
            trace.append(dict(at=w['at'],choice=c,available=step['available'],status=status,gain=gain,predictions=step['predictions']))
        branches[treatment]=dict(net=net,future=net-trace[0]['gain'],trace=trace)
    return dict(at=start,until=end,receipt=original[start]['id'],complete=end<=data['streams'][p][-1]['at'],
        contentGain=branches['visible']['future']-branches['masked']['future'],
        targetWithDelivery=branches['visible']['future']-branches['deliveryOnly']['future'],
        purchaseGain=branches['visible']['net']-branches['wait']['net'],paths=branches)


def evaluate(root,panel):
    data=base.read_corpus(here if panel=='primary' else previous)
    db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/'rotation-scope/ledger.sqlite.gz').read_bytes()))
        receipts={(p,at):json.loads(raw) for p,at,raw in db.execute('SELECT provider,at,receipt FROM decisions')}
    finally: db.close()
    result={}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],text=True,encoding='utf8',
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE) as actor:
        try:
            for p,ws in data['streams'].items():
                original={at:d for (n,at),d in receipts.items() if n==p};windows=[w for w in ws if w['candidates']]
                prior=[];facts=[];events=[];selected=[];until=-1
                for i,w in enumerate(windows):
                    d=original[w['at']];c=d['chosenModel']
                    if c!=base.skip:
                        if w['at']>base.split:
                            event=replay(actor,data,p,windows,i,prior,facts,original);events.append(event)
                            if event['complete'] and event['at']>until: selected.append(event);until=event['until']
                        facts.append(purchase(data,p,w,c,d['id']))
                    prior.append(slot(w,c,d['id'],d['predictions']))
                result[p]=dict(events=events,independent=[r['receipt'] for r in selected],
                    contentGain=sum(r['contentGain'] for r in selected) if selected else None,
                    purchaseGain=sum(r['purchaseGain'] for r in selected) if selected else None)
        finally: actor.stdin.close()
        assert actor.wait(timeout=10)==0
    return result

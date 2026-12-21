"""Post hoc terminal-horizon paired feedback interventions on actual held-out paid grants."""
import gzip
import json
import sqlite3
import subprocess
from grade import here,read_corpus,split,skip,price,label,plan


def query(actor,w,targets,observations,past):
    msg=dict(at=w['at'],upstream=w['version'],candidates=[dict(name=n,version=v) for n,v in w['candidates']],
        facts=[dict(receipt=r['id'],consumer=r['name'],upstream=r['upstream'],range=r['outcome']['declaration'],
                    hit=r['outcome']['hit'],evaluation=True) for r in targets if r['outcome']['usable']],
        observations=[dict(receipt=r['id'],consumer=r['name'],retrieved=r['outcome']['retrieved'],adjudicable=r['outcome']['usable'])
                      for r in observations],past=[dict(at=r['at'],id=r['id'],version=r['version'],chosen=r['choice'],predictions=r['predictions']) for r in past])
    actor.stdin.write(json.dumps(msg)+'\n');actor.stdin.flush()
    result=json.loads(actor.stdout.readline())
    expected,_,f,dv,_,contract=plan(w,targets,past,'delivery',delivery_rows=observations)
    assert result==dict(choice=expected,predictions=f,delivery=dv,available=contract['available'])
    return result


def branches(actor,data,p,windows,start,previous,logged,future):
    reports={}
    for treatment in ('visible','hideTarget','hideDelivery','masked','skip'):
        targets=list(logged);observations=list(logged);past=list(previous);trace=[];net=0.;reads=hits=0
        for j,w in enumerate(windows[start:]):
            step=query(actor,w,targets,observations,past)
            actual=future[w['at']];rid=actual['id'] if treatment=='visible' or j==0 else 'branch.'+str(w['at'])
            if j==0 or treatment=='visible':
                assert (actual['chosenModel'],actual['predictions'],actual['context']['delivery'])==(step['choice'],step['predictions'],step['delivery'])
            action=skip if j==0 and treatment=='skip' else step['choice']
            gain=0.;status=None
            if action!=skip:
                raw,y=label(data,p,w,action)
                obs=dict(at=w['at'],id=rid,name=action,upstream=w['version'],outcome=y)
                if j or treatment in ('visible','hideDelivery'): targets.append(obs)
                if j or treatment in ('visible','hideTarget'): observations.append(obs)
                gain=y['hit']-price;reads+=1;hits+=y['hit'];status=y['status']
            net+=gain;trace.append(dict(at=w['at'],chosen=action,available=step['available'],gain=gain,status=status,
                                         predictions=step['predictions']))
            past.append(dict(at=w['at'],id=rid,version=w['version'],choice=action,predictions=step['predictions']))
        reports[treatment]=dict(initial=trace[0]['gain'],future=net-trace[0]['gain'],net=net,reads=reads,alerts=hits,trace=trace)
    visible=reports['visible']['future']; masked=reports['masked']['future']
    return dict(paths=reports,futureContentGain=visible-masked,allVsSkip=reports['visible']['net']-reports['skip']['net'],
                deliveryWithTarget=visible-reports['hideDelivery']['future'],targetWithDelivery=visible-reports['hideTarget']['future'],
                interaction=visible-reports['hideTarget']['future']-reports['hideDelivery']['future']+masked)


def evaluate(root):
    data=read_corpus(here);db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/'primary/learned/ledger.sqlite.gz').read_bytes()))
        receipts={(p,at):json.loads(v) for p,at,v in db.execute('SELECT provider,at,receipt FROM decisions')}
    finally: db.close()
    result={}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                          cwd=here.parents[3],text=True,encoding='utf8') as actor:
        try:
            for p,stream in data['streams'].items():
                windows=[w for w in stream if w['candidates']];future={at:d for (n,at),d in receipts.items() if n==p}
                prev=[];logged=[];events=[]
                for i,w in enumerate(windows):
                    at=w['at'];d=future[at];rid=d['id'];c=d['chosenModel']
                    if c!=skip:
                        if at>split: events.append(dict(at=at,receipt=rid,consumer=c,**branches(actor,data,p,windows,i,prev,logged,future)))
                        raw,y=label(data,p,w,c)
                        logged.append(dict(at=at,id=rid,name=c,upstream=w['version'],outcome=y))
                    prev.append(dict(at=at,id=rid,version=w['version'],choice=c,predictions=d['predictions']))
                result[p]=events
        finally: actor.stdin.close()
        assert actor.wait(timeout=10)==0
    return result


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(evaluate(here),indent=2))

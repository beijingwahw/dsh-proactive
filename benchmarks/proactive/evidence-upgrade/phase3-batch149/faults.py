"""Semantic mutation suite, without consulting any trace or score hashes."""
from copy import deepcopy
from reference import load,read
from score import trace,evaluate
from support import audit
import json

def run():
    data,_,digest=load()
    scores=read('scores')
    row=max(scores['series'],key=lambda r:r['scores']['active']['reads'])
    c=next(x for x in data['cases'] if x['key']==row['key'])
    t=trace(c['key'],'active')
    def grade(s):evaluate(c,s,'active',set(),data['protocol'],digest)
    grade(t)
    def reject(fn):
        s=deepcopy(t)
        fn(s)
        try:grade(s)
        except (AssertionError,KeyError):return
        raise AssertionError('accepted invalid evidence')
    def paid(s):return next(w for w in s['windows'] if w['result']['fact']['inspection'])
    def state(s):return s['windows'][31]['result']['state']
    def current(s):return s['windows'][32]
    def record(s):return current(s)['saved']['records'][0]
    def receipt(s,k,v):
        x=json.loads(current(s)['receipt'])
        x[k]=v
        current(s)['receipt']=json.dumps(x)
    def alter(s,fn):
        x=json.loads(current(s)['receipt'])
        fn(x['plan'])
        current(s)['receipt']=json.dumps(x)
    mutations=[
      lambda s:receipt(s,'coin',-1),
      lambda s:receipt(s,'probabilities',[.5,.5]),
      lambda s:receipt(s,'joint',[0,0,1,0]),
      lambda s:receipt(s,'remaining',17),
      lambda s:receipt(s,'version','paired-direction.v0'),
      lambda s:current(s)['artifacts'].clear(),
      lambda s:current(s)['saved']['operations']['records'][0].update(state='outcome-unknown'),
      lambda s:current(s)['result']['fact'].update(chosen=3),
      lambda s:current(s)['result']['fact'].update(operation='wrong'),
      lambda s:record(s)['decision']['context']['actionRandomization'].update(numerator=-1),
      lambda s:record(s)['verdict'].update(goalAchieved=not record(s)['verdict']['goalAchieved']),
      lambda s:record(s)['observation']['files'].update(s1='eA=='),
      lambda s:current(s)['meter'].update(wall=200000),
      lambda s:state(s).update(rank=1-state(s)['rank']),
      lambda s:state(s)['mass'].__setitem__(0,-1),
      lambda s:state(s).update(spent=70),
      lambda s:s['windows'].reverse(),
      lambda s:s['windows'].pop(),
      lambda s:current(s).update(result=deepcopy(s['windows'][33]['result'])),
      lambda s:alter(s,lambda x:x.update(gain=99)),
      lambda s:alter(s,lambda x:x['options'][1].update(later=100)),
      lambda s:alter(s,lambda x:x['options'][2]['branches'][0].update(mask=0)),
      lambda s:alter(s,lambda x:x['options'][0]['branches'][0].update(rank=3)),
      lambda s:alter(s,lambda x:x['options'][0]['branches'][0].update(p=0)),
      lambda s:receipt(s,'ordering',[1,1]),
      lambda s:receipt(s,'previous',None),
      lambda s:receipt(s,'model','x'),
      lambda s:receipt(s,'choice',9),
      lambda s:current(s).update(binding='0'*64),
      lambda s:current(s)['result'].update(anchor='0'*64),
      lambda s:paid(s)['saved']['records'][0]['information']['observation'].update(digest='0'*64),
      lambda s:paid(s)['saved']['records'][0]['information']['observation'].update(decisionId='wrong'),
      lambda s:paid(s)['saved']['records'][0]['information'].update(attempts=2),
      lambda s:paid(s)['result']['fact'].update(inspection=None),
      lambda s:paid(s)['result']['state'].update(mask=0),
    ]
    for fn in mutations:reject(fn)
    x=read('credit')['rows'][0]
    def law(p):
        a=json.loads(x['receipt'])
        a.update(probabilities=p)
        return dict(x,receipt=json.dumps(a))
    cases=[dict(x,observed=40),law(None),law([]),law([.5,.4,.2]),dict(x,choice=-1)]
    for v in cases:
        try:audit([v],'free')
        except ValueError:continue
        raise AssertionError('invalid support was accepted')
    assert audit([x],'self')['ips'] is None
    for p,reason in [(0.,'no support'),(1/16,'weights')]:
        j=0 if p else 1
        a=json.loads(x['receipt'])
        a.update(probabilities=[p,1-p,0],choice=j)
        values=[dict(x,receipt=json.dumps(a),decision=str(i),choice=j,i=i,observed=1.) for i in range(36)]
        v=audit(values,'free')
        assert v['reason']==reason and v['ips'] is v['dr'] is None
    try:audit([x,x],'self')
    except ValueError:pass
    else:raise AssertionError('duplicate decision')
    print('Rejected',len(mutations),'semantic and',len(cases),'support mutations')

if __name__=='__main__':run()

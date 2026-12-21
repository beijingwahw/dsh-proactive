"""Semantic mutation suite, without consulting any trace or score hashes."""
from copy import deepcopy
from reference import load,read
from score import trace,evaluate
from support import audit
import json

def run():
    data,_,digest=load()
    scores=read('scores')
    row=max(scores['series'],key=lambda r:r['scores']['trial']['reads'])
    c=next(x for x in data['cases'] if x['key']==row['key'])
    t=trace(c['key'],'trial')
    def grade(s):evaluate('trial',c,s,digest,set(),data['protocol'])
    grade(t)
    def reject(fn):
        s=deepcopy(t)
        fn(s)
        try:grade(s)
        except (AssertionError,KeyError):return
        raise AssertionError('accepted invalid evidence')
    def paid(s):return next(w for w in s['windows'] if w['result']['disclosure'])['result']
    def state(s):return s['windows'][31]['result']['state']
    def current(s):return s['windows'][32]
    def record(s):return current(s)['saved']['records'][0]
    def receipt(s,k,v):
        x=json.loads(current(s)['receipt'])
        x[k]=v
        current(s)['receipt']=json.dumps(x)
    def intent(s,idx,fn):
        w=s['windows'][idx]
        x=json.loads(w['intent'])
        fn(x)
        w['intent']=json.dumps(x,separators=(',',':'))
    def quote(s,**change):
        intent(s,31,lambda x:x['feedback']['quote'].update(change))
    def when(s):return next(i for i,w in enumerate(s['windows']) if w['result']['disclosure'])
    mutations=[
      lambda s:receipt(s,'expected',2),
      lambda s:receipt(s,'probabilities',[.5,.5]),
      lambda s:receipt(s,'joint',[0,0,1,0]),
      lambda s:receipt(s,'remaining',17),
      lambda s:receipt(s,'version','paired-trial.v0'),
      lambda s:current(s)['artifacts'].clear(),
      lambda s:current(s)['saved']['operations']['records'][0].update(state='outcome-unknown'),
      lambda s:intent(s,32,lambda x:x['fact'].update(value=12345678)),
      lambda s:intent(s,32,lambda x:x['source'].update(operationId='wrong')),
      lambda s:record(s)['decision']['context']['actionRandomization'].update(numerator=-1),
      lambda s:record(s)['verdict'].update(goalAchieved=not record(s)['verdict']['goalAchieved']),
      lambda s:record(s)['observation']['files'].update(s1='eA=='),
      lambda s:current(s)['meter'].update(wall=200000),
      lambda s:state(s).update(rank=1-state(s)['rank']),
      lambda s:state(s)['mass'][0].__setitem__(0,-1),
      lambda s:state(s).update(spent=70),
      lambda s:s['windows'].reverse(),
      lambda s:s['windows'].pop(),
      lambda s:current(s).update(result=deepcopy(s['windows'][33]['result'])),
      lambda s:quote(s,draw=-1),
      lambda s:quote(s,probabilities={'stop':.5,'observe':.5}),
      lambda s:quote(s,probabilities=None),
      lambda s:quote(s,net=3.14),
      lambda s:quote(s,remaining=0),
      lambda s:current(s).update(binding='0'*64),
      lambda s:current(s)['result'].update(anchor='0'*64),
      lambda s:receipt(s,'forecasts',dict(write=[0,0],skip=None)),
    ]
    if row['scores']['trial']['reads']:
        mutations.extend([
          lambda s:paid(s)['disclosure']['source'].update(decisionId='unbound'),
          lambda s:paid(s)['disclosure'].update(role=1-paid(s)['disclosure']['role']),
          lambda s:paid(s)['disclosure'].update(digest='0'*64),
          lambda s:paid(s).update(disclosure=None),
          lambda s:paid(s)['state']['trial']['skip'][0].__setitem__(1,-.1),
          lambda s:intent(s,when(s)+1,lambda x:x.update(origin=None)),
          lambda s:intent(s,when(s)+4,lambda x:x['feedback']['verdict'].update(support=5)),
          lambda s:intent(s,when(s)+4,lambda x:x['feedback']['verdict'].update(logGain=100)),
          lambda s:intent(s,when(s)+4,lambda x:x['feedback']['verdict'].update(brierGain=100)),
          lambda s:intent(s,when(s)+4,lambda x:x['feedback']['verdict'].update(accept=not x['feedback']['verdict']['accept'])),
        ])
    for fn in mutations:reject(fn)
    x=read('support')['rows'][0]
    cases=[dict(x,observed=40),dict(x,probabilities=None),dict(x,probabilities={}),
        dict(x,probabilities={'stop':.5,'observe':.4}),dict(x,action='unknown')]
    for v in cases:
        try:audit([v],'stop')
        except ValueError:continue
        raise AssertionError('invalid support was accepted')
    assert audit([x],'self')['ipsMeanDifference'] is None
    for p,reason in [(0.,'uncovered action'),(1/16,'low overlap')]:
        values=[dict(x,decision=str(i),action='observe' if p else 'stop',observed=-1.,
            probabilities={'stop':1-p,'observe':p}) for i in range(36)]
        r=audit(values,'observe')
        assert r['reason']==reason and r['ipsMeanDifference'] is None
    try:audit([x,x],'self')
    except ValueError:pass
    else:raise AssertionError('duplicate decision')
    print('Rejected',len(mutations),'semantic and',len(cases),'support mutations')

if __name__=='__main__':run()

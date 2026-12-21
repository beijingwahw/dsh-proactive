"""Semantic mutation suite, without consulting any trace or score hashes."""
from copy import deepcopy
from reference import load,read
from score import trace,evaluate
from support import audit
import json

def run():
    data,_,digest=load()
    scores=read('scores')
    row=max(scores['series'],key=lambda r:r['scores']['full']['reads'])
    c=next(x for x in data['cases'] if x['key']==row['key'])
    t=trace(c['key'],'full')
    def grade(s):evaluate('full',c,s,digest,set())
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
    mutations=[
      lambda s:receipt(s,'expected',2),
      lambda s:receipt(s,'probabilities',[.5,.5]),
      lambda s:receipt(s,'joint',[0,0,1,0]),
      lambda s:receipt(s,'remaining',17),
      lambda s:receipt(s,'version','paired-drift.v0'),
      lambda s:current(s)['artifacts'].clear(),
      lambda s:current(s)['saved']['operations']['records'][0].update(state='outcome-unknown'),
      lambda s:current(s)['result']['fact'].update(value=12345678),
      lambda s:current(s)['result']['fact'].update(operationId='wrong'),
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
      lambda s:s['windows'][31]['result']['offer'].update(taskId='foreign'),
      lambda s:s['windows'][31]['result']['offer']['quote'].update(probabilities=None),
      lambda s:s['windows'][31]['result']['offer']['quote'].update(net=65),
      lambda s:s['windows'][31]['result']['offer']['quote']['branches'][0].update(rank=5),
    ]
    if row['scores']['full']['reads']:
        mutations.extend([
          lambda s:paid(s)['disclosure'].update(decisionId='unbound'),
          lambda s:paid(s)['disclosure'].update(role=paid(s)['fact']['role']),
          lambda s:paid(s)['disclosure'].update(digest='0'*64),
          lambda s:paid(s).update(disclosure=None),
        ])
    for fn in mutations:reject(fn)
    x=read('support')['rows'][0]
    cases=[dict(x,observed=40),dict(x,probabilities=None),dict(x,probabilities={}),
        dict(x,probabilities={'stop':.5,'observe':.5}),dict(x,action='unknown')]
    for v in cases:
        try:audit([v],'stop')
        except ValueError:continue
        raise AssertionError('invalid support was accepted')
    print('Rejected',len(mutations),'semantic and',len(cases),'support mutations')

if __name__=='__main__':run()

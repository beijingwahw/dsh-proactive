"""Each mutation is fed directly to the independent scorer before any file hash check."""
from score177 import trace,score,prefix,read,HERE
from copy import deepcopy
import json

def main():
    inputs=read(HERE/'inputs.json')
    pre=prefix(0,0,inputs,set())
    path=trace('native/0-0-prudent.json.gz')
    case=inputs['cases'][0]
    def verify(t):score(t,0,0,'prudent',case,pre,set())
    verify(path)
    count=0
    for field in ['bonus','deviation','meanContrast','switchProbability','future','risk','total','probe','probability','trial','mask','quote','behavior','truth','draw','completion','pending','cost','operation']:
        j=int(field in ('bonus','deviation','meanContrast','switchProbability','future','risk','total'))
        d=deepcopy(path['days'][j])
        t=dict(path,days=[*path['days'][:j],d,*path['days'][j+1:]])
        w=d['w']
        p=json.loads(d['admission'])
        a=p['plan']
        r=w['saved']['records'][0]
        if j:a['rollout'][field]+=.2
        elif field=='probe':w['fact']['inspected']=False
        elif field=='probability':a['probabilities'][0]=.5
        elif field=='trial':p['key']='0'*64
        elif field=='mask':a['support'][15]+=.001
        elif field=='quote':a['quote']['net']+=.1
        elif field=='behavior':r['decision']['behaviorProbabilities']['s0']=.1
        elif field=='truth':r['verdict']['goalAchieved']=not r['verdict']['goalAchieved']
        elif field=='draw':r['decision']['context']['actionRandomization']['numerator']^=1
        elif field=='completion':d['status']['rescues']+=1
        elif field=='pending':d['pending']=path['days'][15]['pending']
        elif field=='cost':r['verdict']['costs']['total']=0
        elif field=='operation':r['operationId']='unbound'
        d['admission']=json.dumps(p)
        try:verify(t)
        except AssertionError:count+=1
        else:raise AssertionError(field)
    assert count==19
    print('Rejected',count,'counterfeit decisions and receipts.')


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

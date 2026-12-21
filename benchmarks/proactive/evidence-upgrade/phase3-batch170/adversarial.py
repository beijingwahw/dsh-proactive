"""Challenge semantic checks independently of artifact checksums."""
from types import SimpleNamespace
import json,runpy
from corpus import HERE,read,sha
from transition_oracle import check
score=SimpleNamespace(**runpy.run_path(str(HERE/'score.py')))


def main():
    inputs=read(HERE/'inputs.json')
    cfg=read(HERE/'protocol.json')
    def audit(t):
        score.evaluate(t,'temporal',0,inputs,cfg,sha(HERE/'inputs.json'),set())
    trace=score.trace(0,'temporal')
    audit(trace)
    for error in ('dependence','decision','tail','abstain','memory','source','billing'):
        day=trace['days'][64]
        raw=json.dumps(day)
        admission=json.loads(day['admission'])
        p=admission['plan']
        w=p['window']
        if error=='dependence':
            # Keep every one-day marginal unchanged.
            q=w['tables'][0]
            eps=min(.0001,q[0][1]/2,q[1][0]/2)
            assert eps>1e-8
            for z in (0,1):
                for t in (0,1):q[z][t]+=eps if z==t else -eps
        if error=='decision':
            probs=w['probabilities']
            w['probabilities']=probs[1:]+probs[:1]
        if error=='tail':w['candidates'][0]['next']+=.5
        if error=='abstain':p['readProbabilities']=[1/8]*8
        if error=='memory':day['state']['weights']=trace['days'][63]['state']['weights']
        if error=='source':day['windows'][0]['fact']['attempt']=day['windows'][1]['fact']['attempt']
        if error=='billing':day['meter']['user']=0
        if error in ('dependence','decision','tail','abstain'):
            day['admission']=json.dumps(admission,separators=(',',':'))
        try:audit(trace)
        except AssertionError:pass
        else:raise AssertionError('accepted '+error)
        trace['days'][64]=json.loads(raw)
    print('Seven mutations rejected, including changed dependence with preserved marginals.')


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

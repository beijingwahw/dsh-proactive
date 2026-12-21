"""Independent coverage check after sealing the log-only interval.
The native target run is available to the grader, never the estimator.
"""
from score import read,trace,check,LO,HI
from math import fsum
import json

def grade():
    support=read('support')
    assert [(x['log'],x['target']) for x in support]==[
        ('myopic','marginal'),('full','blind'),('full','round'),('full','free'),('marginal','marginal')]
    for report in support:
        rows=report['rows']
        assert len(rows)==report['count']==256
        missing=unknown=0
        for k in range(4):
            log=trace(k,report['log'])
            target=trace(k,report['target'])
            for t in range(32,96):
                day=log['days'][t]
                a=json.loads(day['admission'])
                b=json.loads(target['days'][t]['admission'])
                assert a['plan']['direct']==b['plan']['direct']
                j=a['plan']['selected']
                u=b['plan']['selected']
                def reward(x,m):return 0 if m is None else 10.5*int(x['state']['evidence'][m]['disclosed'] is True)-.4
                value=reward(day,j)
                actual=reward(target['days'][t],u)
                missing+=int(j!=u)
                possible={value}
                if j!=u:
                    possible={0}
                    if u is not None:
                        possible={-.4}
                        d=day['windows'][u]['fact']['draw']
                        if LO<=d<HI and not day['windows'][u]['fact']['hit']:possible.add(10.1)
                assert actual in possible
                unknown+=int(len(possible)>1)
                check(rows[k*64+t-32],dict(panel=k,index=t,contextKey=a['key'],action=0 if j is None else j+1,
                      behavior=a['plan']['probabilities'],target=b['plan']['probabilities'],reward=value,
                      lower=min(possible),upper=max(possible)))
        same=256-missing
        assert missing==report['missing'] and unknown==report['unknown']
        assert report['weight']==report['ess']==same and report['maximum']==int(same>0)
        for f in ('lower','upper','reward'):check(report[f],fsum(r[f] for r in rows))
        if missing:assert report['ips'] is None
        else:check(report['ips'],report['reward']/256)
    print('Native alternative payoffs fall within all 1280 log-only intervals.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    grade()

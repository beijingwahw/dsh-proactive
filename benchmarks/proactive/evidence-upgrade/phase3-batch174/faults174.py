"""Counterfeits of the early-stop certificate and the admission."""
from copy import deepcopy
from score174 import evaluate,read,HERE
import json

def main():
    pre=read(HERE/'traces/0-random.json.gz')['days']
    t=read(HERE/'native/0-bounded.json.gz')
    evaluate(0,'bounded',t,pre,set())
    bad=0
    for field in ('bound','margin','outside','queries','skipped','prediction','arm','hit','draw'):
        altered=dict(t,days=[deepcopy(t['days'][0]),*t['days'][1:]])
        day=altered['days'][0]
        cert=day['certificate']
        adm=json.loads(day['admission'])
        w=day['windows'][0]['saved']['records'][0]
        if field=='skipped':cert[field]=not cert[field]
        elif field in cert:cert[field]+=1
        elif field=='prediction':adm['laws'][0][1][0]+=.01
        elif field=='arm':adm['actions'][0]^=1
        elif field=='hit':w['verdict']['goalAchieved']=not w['verdict']['goalAchieved']
        elif field=='draw':w['decision']['context']['actionRandomization']['numerator']^=1
        day['admission']=json.dumps(adm)
        try:evaluate(0,'bounded',altered,pre,set())
        except AssertionError:bad+=1
        else:raise AssertionError(field)
    assert bad==9
    print('Rejected',bad,'mutated native records')


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

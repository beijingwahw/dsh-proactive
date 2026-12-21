"""Test every exact counterexample value and the integrity of scored plans."""
import json
import subprocess
from counter import solve,example
from score_native import HERE,trace,start,plan,check
from copy import deepcopy


def rejects(original, expected, mutate):
    fake=deepcopy(original)
    mutate(fake)
    try:
        check(fake,expected)
    except AssertionError:
        return
    raise AssertionError('counterfeit accepted')


def main():
    pairs=solve(example())
    actual=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'test.mjs')]))
    for key,horizon in [('q',1),('p',2)]:
        proposal=actual[key]
        assert proposal['horizon']==horizon
        assert len(proposal['candidates'])==len(pairs)
        assert {tuple(c['actions']) for c in proposal['candidates']}==set(pairs)
        for candidate in proposal['candidates']:
            immediate,both=pairs[tuple(candidate['actions'])]
            follow=both-immediate if horizon==2 else 0
            assert abs(candidate['now']-float(immediate))<1e-12
            assert abs(candidate['next']-float(follow))<1e-12
            assert abs(candidate['value']-float(immediate+follow))<1e-12
    t=trace(0,'joint')
    states=start(5)
    from joint_oracle import learn
    for i,day in enumerate(t['days'][:48]):
        states=learn(states,'joint',i,day['state']['samples'])
    p=json.loads(t['days'][48]['admission'])['plan']
    target=plan(states,'joint',48,[0]*5,16,p['coin'])
    check(p,target)
    for mutate in (lambda q:q['joint']['candidates'][-1].update(next=99),
                   lambda q:q['joint']['candidates'][0].update(actions=[3]*5),
                   lambda q:q['joint'].update(horizon=1),
                   lambda q:q['joint'].update(probabilities=None),
                   lambda q:q['joint'].update(chosen=-1),
                   lambda q:q['joint']['forecasts'][0].reverse(),
                   lambda q:q.update(readProbabilities=[1/6]*6)):
        rejects(p,target,mutate)
    print('24 exact candidate values verified, 7 forged plan variants rejected')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

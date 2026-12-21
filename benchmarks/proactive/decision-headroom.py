"""Finite-task improvement bounds for an exogenous sequence with per-task action budgets."""
from math import isfinite


def decision_headroom(tasks):
    """Each task provides its ID, the baseline action, and per-action return intervals.

    Choosing the baseline again has exactly zero incremental return, even if its
    own outcome is uncertain. Rewards must be in common additive units. The
    benchmark author must establish feasibility and supply external outcome bounds;
    bounds on an unobserved action must never be filled from the actor's prediction.
    This is a hindsight ceiling, not a point estimate of a deployable policy's value.
    """
    cases={}
    for key,chosen,rewards in tasks:
        if key in cases or chosen not in rewards:
            raise ValueError('duplicate task or unavailable baseline action')
        for lo,hi in rewards.values():
            if not (isfinite(lo) and isfinite(hi) and lo<=hi):
                raise ValueError('finite ordered action return bounds required')
        base_lo,base_hi=rewards[chosen]
        alternatives=[v for action,v in rewards.items() if action!=chosen]
        low=max([0,*(lo-base_hi for lo,_ in alternatives)])
        high=max([0,*(hi-base_lo for _,hi in alternatives)])
        cases[key]=dict(lower=low,upper=high,baseline=chosen,candidates=len(rewards))
    return dict(lower=sum(c['lower'] for c in cases.values()),upper=sum(c['upper'] for c in cases.values()),
                tasks=len(cases),contested=sum(c['candidates']>1 for c in cases.values()),
                possibleImprovements=sum(c['upper']>0 for c in cases.values()),
                certainImprovements=sum(c['lower']>0 for c in cases.values()),cases=cases)

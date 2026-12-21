"""Counterexamples where a plausible total or unchanged decisions conceal an invalid accounting path."""
from copy import deepcopy
from verify import compare_branches

origin='original'
provider='test'
event=dict(decision=origin,immediate=.75,contentGain=0,totalGain=.75)
arms={}
for arm,key in [('exposed','exposedFuture'),('masked','maskedFuture'),('skipped','skipIndexFuture')]:
    branch_id=origin+'/'+arm+'/2'
    d=dict(decision=dict(id=branch_id,chosen='client',candidates=['client','@skip'],predictions={'client':.5,'@skip':0},
                         budget=.25,behaviorProbabilities={'client':1,'@skip':0}),
           at=2,grant=dict(receipt=branch_id,price=.25,hit=0,digest='a'*64))
    arms[arm]=dict(arm=arm,sourceDecision=origin,indexAt=1,indexCost=0 if arm=='skipped' else .25,
                   indexCredit=0 if arm=='skipped' else 1,visibleAtStart=[origin] if arm=='exposed' else [],
                   futureNet=-.25,decisions=[d])
    event[key]=['client']
    event[key+'Net']=-.25
results=dict(interventions={provider:dict(events=[event])})
paths={provider:[dict(origin=origin,at=1,arms=arms)]}
compare_branches(results,paths)


def rejects(mutator):
    broken=deepcopy(paths)
    mutator(broken[provider][0]['arms']['masked'])
    try: compare_branches(results,broken)
    except (AssertionError,ValueError): return
    raise AssertionError('accepted '+mutator.__name__)


def wrong_price(arm):
    arm['decisions'][0]['grant']['price']=0


def invented_success(arm):
    arm['decisions'][0]['grant']['hit']=1


def wrong_probability(arm):
    arm['decisions'][0]['decision']['behaviorProbabilities']={'client':.5,'@skip':.5}


def leaked_evidence(arm):
    arm['visibleAtStart']=[origin]


def wrong_receipt(arm):
    arm['decisions'][0]['grant']['receipt']='unrelated'


for mutate in [wrong_price,invented_success,wrong_probability,leaked_evidence,wrong_receipt]:
    rejects(mutate)
print('passed: costs, hits, behavior probabilities, hidden evidence and receipt binding')

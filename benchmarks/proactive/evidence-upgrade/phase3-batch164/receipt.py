"""Verify the registered proof and every actual archive attempt."""
import json,hashlib,re
from audit_oracle import check,review,sha,HI,LO,GRID

def verify(audit,history,mode,tape,inventory,cases,ids):
    prefix=inventory['protocol']
    def lookup(q):
        j,i=q['stream'],q['index']
        f=history['observed'][i][j]
        assert not f['hit'] and LO<=f['draw']<HI and f['inspected'] is None
        return cases[j]['values'][i][1-f['chosen']]<=1000
    spec,proof=review(mode,history['items'],tape[64],lookup)
    check(audit['spec'],spec)
    check(audit['proof'],proof)
    assert audit['proof']['decision']==proof['decision']
    meter=audit['meter']
    assert set(meter)=={'user','system'} and all(type(x)==int and x>=0 for x in meter.values())
    assert audit['operations']['version']==1
    assert len(proof['steps'])<=16
    for s,record,opened in zip(proof['steps'],audit['operations']['records'],audit['opened'],strict=True):
        w=s['answer']
        op=w['operation']
        e=inventory['entries'][op]
        assert e['revision']==w['revision']
        check(opened,dict(operation=op,bytes=1024,sha=e['sha']))
        identity=dict(tenantId='paired',instanceId=prefix,occurrence='archive-config-v1/'+w['revision'])
        params=['archive-config-v1',dict(operation=op,entry=e)]
        binding=hashlib.sha256(json.dumps(params,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        attempt,=record['attempts']
        assert re.fullmatch(r'attempt[.][a-f0-9-]{36}',attempt['id'])
        assert attempt['id'] not in ids
        ids.add(attempt['id'])
        assert type(attempt['startedAt'])==type(attempt['updatedAt'])==int
        assert 0<=attempt['startedAt']<=attempt['updatedAt']
        check(attempt,dict(id=attempt['id'],state='tool-completed',startedAt=attempt['startedAt'],
            updatedAt=attempt['updatedAt'],evidence=e['sha'],receiptId=str(w['qualifies']).lower()))
        check(record,dict(id=op,identity=identity,binding=binding,state='tool-completed',cancelRequested=False,attempts=[attempt]))
    # Same reference orders and prices. This contrast is exact for the
    # archive only. Every possible rescue is either observable or in items.
    truth=sum(q['sign']*lookup(q) for q in history['items'])
    stop=proof['stop']
    assert stop['lower']<=truth<=stop['upper']
    p=proof['decision']['probabilities'][1]
    loss=10.5*(max(0,truth)-truth*p)
    spent=.4*len(proof['steps'])
    if mode=='adaptive':
        root=proof['steps'][0]['before'] if proof['steps'] else stop
        limit=min(root['plan']['read'],root['plan']['stop']['loss']) if root['plan']['read'] is not None else root['plan']['stop']['loss']
        assert loss+spent<=limit+1e-9
    return proof,dict(contrast=truth,questions=len(spec['items']),audits=len(proof['steps']),choice=proof['decision']['choice'],
        probability=p,lower=stop['lower'],upper=stop['upper'],expectedRegret=loss,reviewCost=spent+loss)

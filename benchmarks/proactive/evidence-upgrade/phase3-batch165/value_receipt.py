"""Verify the registered proof and every actual archive attempt."""
import json,hashlib,re
from value_oracle import check,review,sha,HI,LO,GRID

def verify(audit,history,mode,tape,inventory,cases,ids,states):
    prefix=inventory['protocol']
    def lookup(q):
        j,i=q['stream'],q['index']
        f=history['observed'][i][j]
        assert f['hit']==q['hit'] and f['chosen']==q['role'] and f['inspected'] is None
        return cases[j]['values'][i][1-f['chosen']]<=1000
    spec,proof,updated=review(mode,states,history['items'],tape[64],lookup)
    check(audit['spec'],spec)
    check(audit['proof'],proof)
    assert audit['proof']['decision']==proof['decision']
    meter=audit['meter']
    assert set(meter)=={'user','system'} and all(type(x)==int and x>=0 for x in meter.values())
    assert audit['operations']['version']==1
    assert len(proof['steps'])<=2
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
    root=proof['steps'][0]['before'] if proof['steps'] else proof['stop']
    peak=max([0.]+[x['gain'] for x in root['choices']])
    return proof,dict(questions=len(spec['items']),audits=len(proof['steps']),choice=proof['decision']['choice'],
        initialValue=root['stop'],opportunity=peak,finalValue=proof['stop']['stop']),updated

from factorial_oracle import *
import re,hashlib,gzip
from math import fsum

def verify_operations(audit,answers,inventory,ids):
    prefix=inventory['protocol']
    assert set(audit)=={'opened','operations'}
    assert set(audit['operations'])=={'version','records'}
    assert audit['operations']['version']==1
    assert len(answers)<=2
    for w,record,opened in zip(answers,audit['operations']['records'],audit['opened'],strict=True):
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

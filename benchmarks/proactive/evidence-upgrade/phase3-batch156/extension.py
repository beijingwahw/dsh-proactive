"""Exploratory missing-version audit. Outcomes from the original trials remain unchanged."""
import json,sys,re,hashlib
from collections import defaultdict
from statistics import mean
from links import read,HERE
from detach import encode
from audit import rate,check
from acquire import operation

def inspect(joint=False,hybrid=False,fast=False):
    inv=read('inventory')
    job=read('query')
    labels={}
    for x in job['input']['direct']:
        assert labels.setdefault(x['operation'],(x['revision'],x['qualifies']))==(x['revision'],x['qualifies'])
    for op,y in inv['entries'].items():
        raw=(HERE/'archive'/(op+'.json')).read_bytes()
        assert len(raw)==1024 and hashlib.sha256(raw).hexdigest()==y['sha']
        doc=json.loads(raw)
        assert doc['operation']==op==operation(inv['protocol'],doc['revision'])
        assert doc['revision']==y['revision']
        lines=doc['raw'].splitlines()
        assert [x.strip() for x in lines if x.startswith('status:')]==['status: up']
        ms,=[int(x.split(':')[1]) for x in lines if x.startswith('responseTime:')]
        assert ms>0
        passed=(ms*2000)//y['normalizer']<=1000
        labels[op]=(doc['revision'],passed)
    if joint:
        original=read('jobs')[0]['input']
        original['available'].extend(job['input']['available'])
        job=dict(name='joint',input=original)
    runs=iter(read('threshold' if fast else 'hybrid' if hybrid else 'combined' if joint else 'acquisitions'))
    methods=['arrival','width','symmetric','pooled','exhaustive'] if joint and not hybrid else read('protocol')['review']['methods']
    if fast:methods=['arrival','width','threshold','forecast','exhaustive']
    fees=defaultdict(list)
    traces={}
    attempts=set()
    for rep in range(5):
        for method in methods[rep:]+methods[:rep]:
            sample=next(runs)
            log=sample['trace']
            assert (log['job'],log['method'],log['rep'])==(job['name'],method,rep)
            fees[method].append(rate(sample))
            path={k:v for k,v in log.items() if k!='rep'}
            assert traces.setdefault(method,path)==path
            ledger=sample['operations']
            assert ledger['version']==1
            fresh=[o for o in log['opened'] if o['operation'] in inv['entries']]
            for row,receipt in zip(ledger['records'],fresh,strict=True):
                op=row['id']
                assert receipt==dict(operation=op,bytes=1024)
                revision,passed=labels[op]
                assert row['identity']==dict(tenantId='paired',instanceId=inv['protocol'],occurrence='archive-config-v1/'+revision)
                payload=encode(['archive-config-v1',dict(operation=op,entry=inv['entries'][op])])
                assert row['binding']==hashlib.sha256(payload).hexdigest()
                assert row['state']=='tool-completed' and row['cancelRequested'] is False
                attempt,=row['attempts']
                assert attempt['state']=='tool-completed' and 0<=attempt['startedAt']<=attempt['updatedAt']
                assert attempt['evidence']==inv['entries'][op]['sha'] and attempt['receiptId']==str(passed).lower()
                assert re.fullmatch(r'attempt[.][a-f0-9-]{36}',attempt['id']) and attempt['id'] not in attempts
                attempts.add(attempt['id'])
    assert next(runs,None) is None
    if joint:
        from joint import verify
        result=verify(job,labels,methods,traces,inv)
    else:result=check(job,labels,methods,traces)
    actual=read('results')['paired']
    assert result['fullBounds']==[actual,actual]
    if not joint:
        assert traces['forecast']['transcript'][0]['lower']==read('linked')['all']['range'][0]
        assert traces['forecast']['transcript'][0]['upper']==read('linked')['all']['range'][1]
    result['meter']={m:{k:round(mean(x[k] for x in a),8) for k in a[0]} for m,a in fees.items()}
    result['limits']={m:[s['transcript'][-1][k] for k in ['lower','upper']] for m,s in traces.items()}
    result['exploratory']=True
    result['deploy']=False
    result['attempts']=len(attempts)
    return result

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('invalid arguments')
    for name in ('extension','joint','hybrid-score','threshold-score'):
        result=inspect(name!='extension',name=='hybrid-score',name=='threshold-score')
        print(result)
        if sys.argv[1:] and not (HERE/(name+'.json')).exists():
            with (HERE/(name+'.json')).open('x',newline='\n') as f:json.dump(result,f,indent=2)
        else:assert result==read(name)

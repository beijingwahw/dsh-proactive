"""Synthetic finite-state check. No imports from the decision implementation."""
from base64 import b64encode
from collections import defaultdict
from fractions import Fraction as F
from hashlib import sha256
from itertools import product
from pathlib import Path
import gzip
import json
import sys

HERE=Path(__file__).resolve().parent
PROTOCOL='a4cf939e8d3024fb5742eb7535a35077d367e9c06f209ff25977913999b6e901'
GRID=2**48
CUT=[0,GRID//20,19*GRID//20,GRID]
S=['s0','s1']
PRIOR=(188/508+369/580)/2
DYNAMIC=('memory','inverted')
def digest(raw):return sha256(raw).hexdigest()
def encode(v):return json.dumps(v,separators=(',',':')).encode()
def content(revision,value):return encode(dict(schema='config.v1',revision=revision,value=value,unit='ms'))
def decision(series,n,source,relation):
    return dict(version='paired-transfer-mechanism.v1',contract='fixed-equal-or-opposite.v1',
        tenantId='mechanism',at=10000+3000*n,targetId=series+'-'+str(n),expiresAt=19000,
        sourceIds=source.copy(),relation=relation,enable=relation!='equal',promotion=False)


def verify(w,ids):
    arm=w['arm']
    equal=w['equal']
    assert type(equal) is bool and len(w['receipts'])==w['i']+1
    series=w['series']
    state='unknown'
    sources=[]
    for n,item in enumerate(w['receipts']):
        r=item['row']
        c=item['config']
        assert c['tenantId']=='mechanism' and c['scopes']==S and c['mode']=='full'
        assert c['acquisitionRule']=='margin-response.v1' and c['informationBudget']==1
        assert c['actionSampling']=='epsilon-uniform-48.v1' and c['objective']=='valid-config'
        at=10000+3000*n
        task=series+'-'+str(n)
        assert r['task']==dict(id=task,phase='eval',windowStart=at,windowEnd=at+1000,deadlineAt=at+2000,remainingTasks=1)
        plan=decision(series,n,sources,state) if arm in DYNAMIC else None
        read=dict(memory=state!='equal',inverted=state!='opposite',always=True,reset=True,never=False)[arm]
        assert json.loads(item['frozen'])==dict(arm=arm,enable=read,decision=plan)
        info=r['information']
        a=r['decision']
        p=r['priorDecision']
        q=info['decision']
        assert info['attempts']==int(read) and info['policy']==('value' if read else 'none')
        assert q['chosenModel']==('inspect:s0' if read else 'none')
        assert q['behaviorProbabilities']==({'none':0,'inspect:s0':1,'inspect:s1':0} if read else {'none':1})
        assert q['context']['parentDecisionId']==p['id']==a['context']['priorDecisionId']
        assert a['context']['informationDecisionId']==q['id']
        for d in [a,p,q]:
            assert d['id'] not in ids and d['nodeId']==task and d['at']==(at+1000 if d is a else at)
            ids.add(d['id'])
            assert d['context']['resourceBudget']==dict(unit='work-credit',total=2.6,modelTokens=0,actionAttempts=1,informationAttempts=1)
        model='70a63f82e5117f5b6edea21f562b880aab3b514018c58de744d8ff89e02258ea'
        mid='/margin-response.v1/margin-model.'+model
        end='/query-budget.1/tracking-task-evidence.v1/half-life.8/epsilon-uniform-48.v1/action-entropy.exact-quadrature'
        assert a['policyVersion']==p['policyVersion']==('valid-config-change.v1/full'+mid+'/task-window.v1'+end if read else 'relation.abstain.v1')
        assert q['policyVersion']=='file-information.v1/'+info['policy']+mid+('' if read else '/relation.abstain.v1')+end
        assert q['candidates']==(['none','inspect:s0','inspect:s1'] if read else ['none'])
        gain=10.5*(CUT[2]-CUT[1])/GRID*PRIOR*(1-PRIOR)-.4
        assert set(q['predictions'])==set(q['context']['predictedGain'])==set(q['candidates'])
        for key in q['candidates']:
            g=0. if key=='none' else gain
            assert abs(q['context']['predictedGain'][key]-g)<1e-12
            expect=PRIOR if key=='none' else PRIOR+(gain+.4)/10.5
            assert abs(q['predictions'][key]-expect)<1e-12
        assert a['candidates']==p['candidates']==S
        assert p['chosenModel']=='s0' and p['behaviorProbabilities']=={'s0':CUT[2]/GRID,'s1':1-CUT[2]/GRID}
        for d,stage in [(p,'prior'),(a,'action')]:
            entropy=d['context']['actionRandomization']
            assert entropy['stage']==stage and entropy['method']=='host-uniform-48.v1' and entropy['sourceId']=='exact-quadrature'
            assert d['context']['temporalGoal']['modelDigest']==model
        assert p['context']['actionRandomization']['numerator']==GRID//2
        assert all(abs(p['predictions'][s]-PRIOR)<1e-14 for s in S)
        assert p['context']['temporalGoal']['sources']==[]
        draw=a['context']['actionRandomization']['numerator']
        assert draw in CUT[:-1]
        if n==w['i']:
            assert state==w['state'] and draw==CUT[w['cell']]
            j=w['j']
        else:
            j=int(r['observation']['files']['s0']==b64encode(content(1,1500)).decode())
        values=[500+1000*j,500+1000*(j if equal else 1-j)]
        raw=[content(1,v) for v in values]
        assert r['baseline']==dict.fromkeys(S,b64encode(content(0,1)).decode())
        assert r['observation']['files']=={s:b64encode(x).decode() for s,x in zip(S,raw)}
        assert r['observation']['at']==at+1000
        if read:
            assert info['observation']==dict(version='file-inspection.v1',scope='s0',decisionId=q['id'],
                operationId=info['operationId'],taskId=task,at=at+1000,digest=digest(raw[0]),
                qualifies=j==0,bytes=b64encode(raw[0]).decode())
        else:assert info.get('observation') is None
        k=int(read and j)
        cut=CUT[2-k]
        assert a['behaviorProbabilities']=={'s0':cut/GRID,'s1':1-cut/GRID}
        for s in S:
            expected=int(not j) if read and s=='s0' else PRIOR
            assert abs(a['predictions'][s]-expected)<1e-14
        choice=int(draw>=cut)
        assert a['chosenModel']==S[choice]
        if read:
            reference=int(draw>=CUT[2])
            assert a['context']['response']==dict(version='same-draw-response.v1',priorId=p['id'],
                reference=S[reference],redirected=choice!=reference,inspected='s0')
        else:assert 'response' not in a['context']
        hit=values[choice]<=1000
        assert json.loads(r['observation']['artifact'])==dict(version='valid-config-change.v1',
            taskId=task,decisionId=a['id'],operationId=r['operationId'],scope=S[choice],digest=digest(raw[choice]))
        ops={o['id']:o for o in item['ops']}
        assert len(ops)==len(item['ops'])==1+read
        for inspect in range(1+read):
            occurrence='inspect-config-v1' if inspect else 'verify-valid-config-v1'
            op='op1.'+digest(encode(['mechanism',task,occurrence]))
            assert op not in ids and op==(info if inspect else r)['operationId']
            ids.add(op)
            record=ops[op]
            assert record['identity']==dict(tenantId='mechanism',instanceId=task,occurrence=occurrence)
            assert record['state']==('effect-confirmed' if inspect else 'goal-verified' if hit else 'tool-completed')
            assert len(record['attempts'])==1
            attempt=record['attempts'][0]
            assert attempt['id'] not in ids
            ids.add(attempt['id'])
        costs=F(17+5*(not hit)+4*read,10)
        assert r['applied'] and r['verdict']['goalAchieved'] is hit and r['verdict']['conditionalEligible']
        assert abs(r['verdict']['costs']['total']-float(costs))<1e-12
        assert abs(r['verdict']['netValue']-float(10*hit-costs))<1e-12
        if choice==1 and read and arm in DYNAMIC:
            sources.extend([q['id'],a['id']])
            state='equal' if (values[0]<=1000)==hit else 'opposite'
    assert w['post']==(decision(series,w['i']+1,sources,state) if arm in DYNAMIC and w['i']<2 else None)
    assert w['stimulus']==dict(values=values,draw=draw,enable=read)
    return state,read,hit,10*hit-costs


def grade(t):
    data=(HERE/'protocol.json').read_bytes()
    assert digest(data)==t['hash']==PROTOCOL and t['synthetic'] is True
    arms=json.loads(data)['arms']
    table={}
    ids=set()
    for w in t['rows']:
        key=tuple(w[k] for k in ('arm','equal','i','state','j','cell'))
        assert key not in table
        table[key]=verify(w,ids)
    used=set()
    def run(arm,equal):
        dist={'unknown':F(1)}
        windows=[]
        for i in range(3):
            after=defaultdict(F)
            net=hits=reads=F()
            for state,mass in dist.items():
                for j,cell in product(range(2),range(3)):
                    key=(arm,equal,i,state,j,cell)
                    used.add(key)
                    target,read,hit,value=table[key]
                    p=mass*F(CUT[cell+1]-CUT[cell],2*GRID)
                    after[target]+=p
                    hits+=p*hit
                    net+=p*value
                    reads+=p*read
            assert sum(after.values())==1
            windows.append(dict(reads=reads,hits=hits,net=net))
            dist=after
        return windows
    raw={a:[run(a,eq) for eq in (True,False)] for a in arms}
    assert used==set(table)
    def avg(a,key,start):return sum(w[key] for path in raw[a] for w in path[start:])/2
    assert raw['reset']==raw['always']
    assert raw['memory'][1]==raw['always'][1]
    assert all(avg('memory','net',1)>avg(a,'net',1) for a in arms if a!='memory')
    expected_pair=(F(CUT[0]+GRID-CUT[2],GRID)+F(GRID-CUT[1],GRID))/2
    improvement=F(1,5)*(expected_pair+1-(1-expected_pair)**2)
    assert avg('memory','net',1)-avg('reset','net',1)==improvement
    assert avg('memory','hits',0)==avg('always','hits',0)
    summary={a:{k:float(avg(a,k,1)) for k in ('net','reads','hits')} for a in arms}
    return dict(synthetic=True,promotion=False,passesMechanism=True,transitions=len(table),
        windows=sum(len(w['receipts']) for w in t['rows']),suffix=summary,delta=str(improvement),
        allTasks={a:float(avg(a,'net',0)) for a in arms},
        byRelation={a:[[{k:str(v) for k,v in w.items()} for w in row] for row in raw[a]] for a in arms})


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    with gzip.open(HERE/'traces.json.gz') as f:t=json.load(f)
    result=grade(t)
    path=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    if not sys.argv[1:]:
        entries=json.loads((HERE/'binding.json').read_bytes())
        base=HERE.parents[3]
        for name,value in entries.items():
            raw=(base/name).read_bytes()
            if digest(raw)!=value and Path(name).suffix in ('.md','.ts','.mjs','.py','.json'):
                raw=raw.replace(b'\r\n',b'\n')
                if digest(raw)!=value:raw=raw.replace(b'\n',b'\r\n')
            assert digest(raw)==value,name
    print(result['suffix'],result['delta'])

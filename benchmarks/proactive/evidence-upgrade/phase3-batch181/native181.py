"""Independently infer all pricing laws, then validate files and downstream outcomes."""
from collections import Counter
from math import fsum
import json,gzip,sys,re
from corpus181 import BASE,HERE,materialize,digest,read
sys.path.insert(0,str(BASE/'phase3-batch175'))
from oracle175 import signal,counts,posterior
sys.path.insert(0,str(BASE/'phase3-batch172'))
sys.path.insert(0,str(BASE/'phase3-batch174'))
from excursion_oracle import outcome,PRIOR,HI,LO,GRID
from transition_oracle import initial,update,sha
from window_oracle import old,base,check,compare_task,js,native_hash,UTILITY
from prefix_oracle import evaluate as verify_prefix

DESIGN=read(HERE/'protocol.json')
VERSION=DESIGN['version']
MODES=DESIGN['modes']
FIELDS=['logical','net','integrated','late']


def trace(path):
    with gzip.open(HERE/path) as f:return json.load(f)


def prefix(i,k,inputs,ids):
    t=trace(f'traces/{i}-{k}-random.json.gz')
    raw=dict(inputs,cases=inputs['cases'][4*i:4*i+4])
    pre=verify_prefix(t,'random',k,raw,DESIGN,digest(HERE/'inputs.json'),ids)
    return pre


def score(t,i,k,m,case,pre,ids):
    length=32
    assert (t['source'],t['panel'],t['mode'])==(i,k,m)
    series=t['series']
    assert re.fullmatch('[a-f0-9-]{36}',series) and series not in ids
    ids.add(series)
    history=[d['state']['samples'][0] for d in pre]
    scope=sha([digest(HERE/'protocol.json'),i,k,series,case['key'],pre[-1]['status']['head']])
    cfg=dict(scope=scope,mode=m,flips=case['flips'])
    head=sha([VERSION,PRIOR,history,cfg])
    direct=initial('temporal')
    masks=[]
    if m not in ('static','reset'):
        for s in history:
            direct=update('temporal',direct,s)
            masks.append(signal(s))
    tally=Counter(dict(hits=0,baseHits=0,rescued=0,reads=0,late=0,integrated=0.,brier=0.,priceBrier=0.,
                       net=0.,logical=0.,gross=0.,cpuMs=0.,wallMs=0.,visible=0))
    work=fsum(d['windows'][0]['saved']['records'][0]['verdict']['costs']['total'] for d in pre)
    meter=dict(user=0,system=0,wall=0.)
    events=[]
    output=[]
    def forecast(v):return list(map(fsum,zip(*v,strict=True)))
    def balance():
        return 16-4*tally['reads']+(0 if m=='capped' else 105*tally['rescued'])
    def state():
        return dict(version=VERSION,head=head,cursor=64+len(events),reads=tally['reads'],
            rescues=tally['rescued'],balance=balance(),gainTenths=105*tally['rescued']-4*tally['reads'])
    def snapshot(x,pending=None):
        check(x,dict(**state(),pending=pending,events=events,masks=masks,ranking=forecast(direct)))
    for d,row in zip(range(64,64+length),t['days'],strict=True):
        r=json.loads(row['admission'])
        ranking=forecast(direct)
        first=int(ranking[1]>ranking[2]+1e-12)
        estimate=posterior(counts(masks),False)
        law=estimate['law']
        possible=d%2==1 and m!='never'
        # Integrate literal utilities, not the TS quote formula.
        gain=fsum(p*(y-x) for p,x,y in zip(law,UTILITY[first],UTILITY[first+2],strict=True))
        probability=(gain+.4)/10.5
        affordable=m=='support' or balance()>=4
        paid=possible and affordable and gain>1e-10
        act=first+2*int(paid)
        p=dict(version=VERSION,mode=m,scope=scope,index=d,previous=head,first=first,ranking=ranking,
             law=law,support=estimate['support'],
             quote=dict(probability=probability,net=gain),available=possible,affordable=affordable,balance=balance(),remaining=16-tally['reads'],
             candidates=[first,first+2] if possible else [first],
             probabilities=[int(not paid),int(paid)] if possible else [1],
             action=act,cost=.4 if paid else 0)
        check(r['plan'],p)
        key=sha(r['plan'])
        assert r['key']==key
        if d==79:snapshot(row['pending'],r)
        else:assert row['pending'] is None
        w=row['w']
        task=json.loads(w['receipt'])
        compare_task(task,dict(series=series,streams=[case['key']]),0,d,key,
                     dict(quotes=[dict(first=first)],selected=0 if paid else None))
        assert w['receipt']==js(task) and w['binding']==native_hash(w)
        native,truth,h,lift,cost=old.native(w,d,task,case,ids)
        z=2*int(truth['s0'])+int(truth['s1'])
        fact,sample,reward=outcome(z,act,case['draws'][d][1])
        assert old.S[fact['chosen']]==native['decision']['chosenModel'] and fact['hit']==bool(h)
        check(w['fact'],fact)
        check(w['sample'],sample)
        assert abs(reward/10-(10*h-cost))<1e-9
        work+=cost
        visible=sample['disclosed'] is not None
        tally.update(hits=h,baseHits=h-lift,rescued=lift,reads=int(paid),visible=int(visible),
            integrated=UTILITY[act][z],late=reward if d>=64+length//2 else 0,
            brier=fsum((x-int(j==z))**2 for j,x in enumerate(r['plan']['law'])),
            priceBrier=(r['plan']['quote']['probability']-int(z==1+first and LO<=fact['draw']<HI))**2)
        output.append(dict(index=d,first=first,paid=paid,gain=gain,lift=lift,reward=reward,
                           selected=fact['chosen'],visible=visible))
        event=dict(key=key,binding=w['binding'],fact=w['fact'])
        head=sha([head,event,sample])
        events.append(event)
        if m not in ('static','frozen'):
            y=dict(sample,role=sample['role']^cfg['flips'][d-64]) if m=='shuffle' else sample
            ref=dict(y,disclosed=None)
            direct=update('temporal',direct,ref)
            masks.append(signal(ref if m=='masked' else y))
            if m=='reset':
                direct=initial('temporal')
                masks=[]
        assert m=='support' or balance()>=0
        check(row['status'],state())
        if d==87:snapshot(row['checkpoint'])
        else:assert row['checkpoint'] is None
        base.meter(row['meter'],meter)
        meter=row['meter']
    snapshot(t['saved'])
    x=pre[-1]['meter']
    cpu=(x['user']+x['system']+meter['user']+meter['system'])/1000
    wall=x['wall']+meter['wall']
    charge=cpu*.001+wall*.0001
    assert 0<=cpu<=90000 and 0<=wall<=180000 and work+charge<=320
    assert tally['reads']<=16 and tally['hits']==tally['baseHits']+tally['rescued']
    logical=sum(r['reward'] for r in output)/10
    assert abs(logical-(10.5*tally['hits']-length*2.2-.4*tally['reads']))<1e-9
    tally.update(logical=logical,net=logical-charge,cpuMs=cpu,wallMs=wall,gross=10.5*tally['rescued']-.4*tally['reads'])
    tally['late']/=10
    tally['work']=work
    return dict(tally),output



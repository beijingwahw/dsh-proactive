"""Post-hoc file executions. Use the unchanged native scorer with the new
policy oracle, proposal encoding and journal namespace injected locally."""
from types import FunctionType
from grade_factorial import evaluate,emit,trace,read,inventory
from factorial_oracle import *
from delayed_build import OUT,main as verify_build
import gzip,hashlib
USES=['reconcile','learn','both']
ARMS=['delay-'+m for m in USES]+['reconcile','unpaid']

class Delayed(Matched):
    def use(self):
        u=self.mode.removeprefix('delay-')
        return dict(release=u in ('reconcile','both'),update=u in ('learn','both'))

    def offer(self):
        # Late conditioning uses today's common evidence and the original
        # revision. No hypothetical answer is read from the test archive.
        r=super().offer()
        a=r['choices'][0] if r['choices'] else None
        take=bool(a and any(a[t]['choice']!=r['stop'] for t in ['pass','fail']))
        return dict(version='deferred-inspection.v1',use=self.mode[6:],index=self.day,baseline=self.b,
            bids=r['bids'],posterior=r['posterior'],first=self.first,start=self.floor,limit=LIMIT,
            used=self.used,stop=r['stop'],choices=r['choices'],next=a['question'] if take else None,
            probabilities=[int(not take),int(take)] if a else [1])

    def accept(self,q,answer):
        assert self.mode[6:] in PAID and self.used==0 and self.open[0]==q
        lower,mass=self.floor,self.w
        Renewal.accept(self,q,answer)
        if not self.use()['release']:self.floor=lower-4
        if not self.use()['update']:self.w=mass

    def plan(self,*args):
        p=super().plan(*args)
        p['version']='deferred-trial.v1'
        if not self.used:p['authorization']['use']=dict(release=False,update=False)
        return p

def policy(mode,*args):
    return (Delayed if mode.startswith('delay-') else Matched)(mode,*args)

def digest(v):
    if isinstance(v,list) and v and v[0]=='matched-experiment.v1':
        return sha(['deferred-experiment.v1',*v[1:]])
    return sha(v)

def verify(x,y):
    if type(y)==dict and y.get('version')=='deferred-inspection.v1':
        y=dict(y)
        choices=y.pop('choices')
        assert len(choices)<=1
        y['alternatives']=choices[0] if choices else None
    check(x,y)

def main():
    verify_build(False)
    deps=dict(evaluate.__globals__,controller=policy,ONLINE=ARMS,sha=digest,check=verify)
    score=FunctionType(evaluate.__code__,deps)
    data,cfg,original=map(read,['inputs','protocol','native'])
    inventory0=inventory.build(data)
    key=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    assert {p.name for p in (OUT/'traces').iterdir()}=={f'{k}-{m}.json.gz' for k in range(4) for m in ARMS}
    ids=set()
    panels=[]
    sim={(x['k'],x['use']):x for x in read('deferred')['rows'] if x['batch']==167}
    for k in range(4):
        row={}
        for mode in ARMS:
            with gzip.open(OUT/'traces'/f'{k}-{mode}.json.gz') as f:t=json.load(f)
            stats,path,actions,_=score(t,mode,k,data,cfg,key,ids,inventory0)
            use=mode.removeprefix('delay-')
            early=trace(k,use)
            for i,(d,a) in enumerate(zip(t['days'],early['days'],strict=True)):
                def actual(s):
                    return [(w['fact']['chosen'],w['fact']['hit'],w['fact']['inspected'],w['fact']['draw']) for w in s['windows']]
                assert actual(d)==actual(a)
                assert json.loads(d['admission'])['plan']['selected']==json.loads(a['admission'])['plan']['selected']
            assert actions==original['decisions'][k][use]
            receipt=[(i,d['witness']) for i,d in enumerate(t['days']) if d['witness']]
            eager=[(i,d['witness']) for i,d in enumerate(early['days']) if d['witness']]
            if mode!=use:
                expected=sim[k,use]
                assert stats['hits']==expected['goals']
                assert expected['paid']==(receipt[0][0] if receipt else None)
                assert len(receipt)<=len(eager)<=1
                if receipt:
                    assert receipt[0][0]>=eager[0][0] and receipt[0][1]==eager[0][1]
                assert stats['minPrefix']>=-LIMIT/10
            else:assert receipt==eager
            assert abs(stats['logical']-original['panels'][k][use]['logical']-.4*(len(eager)-len(receipt)))<1e-8
            row[mode]=stats
        panels.append(row)
    pooled={m:{f:round(fsum(row[m][f] for row in panels),8)
        for f in ['hits','logical','net','audits','cpuMs','wallMs','late','integrated']} for m in ARMS}
    for m,v in pooled.items():print(m,v)
    emit('delayed_native',dict(postHoc=True,deploy=False,panels=panels,pooled=pooled))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

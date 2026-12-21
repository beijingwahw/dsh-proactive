"""Native post-hoc ablations. Reuse every registered evaluator check.
Only the header version and treatment after receipt vary."""
import gzip,json,hashlib,sys
from types import FunctionType
from math import fsum
from grade_renewal import HERE,evaluate,read,emit,sha,Renewal,ONLINE,inventory,trace
from variants import OUT,main as verify_source
MODES=['release','update','neither']


class Channel(Renewal):
    def offer(self):
        # Price the purchase exactly as full learning would at this history.
        channel=self.mode
        try:
            self.mode='duration'
            return dict(super().offer(),mode=channel)
        finally:
            self.mode=channel

    def accept(self,q,answer):
        mass,before=self.w,self.floor
        super().accept(q,answer)
        if self.mode in ('neither','release'):self.w=mass
        if self.mode in ('neither','update'):self.floor=before-4


def digest(v):
    if isinstance(v,list) and v and v[0]=='renewal-experiment.v1':
        return sha(['channel-experiment.v1',*v[1:]])
    return sha(v)


def main():
    verify_source(False)
    # Local dependencies, never patch the registered evaluator's globals.
    dependencies=dict(evaluate.__globals__,Renewal=Channel,ONLINE=MODES,sha=digest)
    score=FunctionType(evaluate.__code__,dependencies)
    data=read('inputs')
    cfg=read('protocol')
    inv=inventory.build(data)
    key=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    ablation=read('ablation')
    rows=[]
    assert set(MODES).isdisjoint(cfg['arms'])
    assert {p.name for p in (OUT/'traces').iterdir()}=={f'{k}-{m}.json.gz' for m in MODES for k in range(4)}
    ids=set()
    for k in range(4):
        row={}
        primary=trace(k,'duration')
        base=[[(w['fact']['chosen'],w['fact']['hit']) for w in d['windows']] for d in primary['days'][:64]]
        for mode in MODES:
            with gzip.open(OUT/'traces'/f'{k}-{mode}.json.gz') as f:t=json.load(f)
            result,path,actions=score(t,mode,k,data,cfg,key,ids,inv)
            assert [list(zip(day[1],day[2],strict=True)) for day in path[:64]]==base
            reference=ablation['panels'][k][mode]
            for field in ('hits','audits','logical','integrated'):
                assert abs(reference[field]-result[field])<1e-7
            for x,y,day in zip(reference['path'],actions,t['days'][64:],strict=True):
                q=day['request']['next']
                assert x['query']==(q and q['index']) and x['chosen']==y['selected']
                assert x['lower']==day['state']['bound']['floor']/10
            row[mode]=result
        rows.append(row)
    totals={m:{key:round(fsum(row[m][key] for row in rows),8) for key in
        ('hits','audits','logical','integrated','net','late','last','changed','blocked')} for m in MODES}
    print('Post-hoc only',totals)
    emit('channels',dict(postHoc=True,native=True,deploy=False,panels=rows,pooled=totals))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

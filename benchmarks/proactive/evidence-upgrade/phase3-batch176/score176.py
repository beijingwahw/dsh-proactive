"""Forward partition by decision and retained information, with no unobserved
file labels. Recover each permission mask's resulting actions independently."""
from concurrent.futures import ProcessPoolExecutor
from fractions import Fraction
from math import comb
from base64 import b64decode
import gzip,json,sys,struct
from record176 import SOURCE,HERE
sys.path.insert(0,str(SOURCE))
from oracle175 import signal,counts,posterior
from score175 import trace,read,check,HI,LO,GRID


def explain(arg):
    index,r=arg
    i,k=divmod(index,4)
    assert (r['i'],r['k'])==(i,k)
    pre=trace(f'traces/{i}-{k}-random.json.gz')
    days=trace(f'native/{i}-{k}-temporal.json.gz')['days']
    initial=[signal(d['state']['samples'][0]) for d in pre['days']]
    pairs=[]
    points=[]
    direct=initial[:]
    slots=[]
    for j,d in enumerate(days,64):
        p=json.loads(d['admission'])['plan']
        first=p['first']
        f=d['w']['fact']
        ref=first^int(f['draw']>=HI)
        paid=j%2==1
        assert p['index']==j and p['action']==first+2*paid
        clues={f['chosen']:f['hit']}
        if paid:clues[first]=f['inspected']
        assert ref in clues
        obs=signal(dict(role=ref,hit=clues[ref],disclosed=None))
        if paid:
            gain=105*(int(f['hit'])-int(clues[ref]))-4
            extra=1<<len(pairs) if len(clues)==2 else 0
            points.append((first,obs,counts(direct)))
            slots.append(dict(bit=extra,gain=gain))
            if extra:pairs.append((j,obs,1<<(2*int(clues[0])+int(clues[1]))))
        direct.append(obs)
    assert slots==r['slots'] and r['days']==[z[0] for z in pairs]
    n=len(pairs)
    size=1<<n
    def vec(key,kind='H'):
        return struct.unpack(f'<{size}{kind}',b64decode(r[key],validate=True))
    choices,credits,memory=vec('choices'),vec('credits','h'),vec('memory')
    hypotheses={0:(list(range(size)),0,0)}
    bins=[1,2,4,8,3,12,5,10]
    visited=set()
    evaluations=0
    for step,(first,obs,c) in enumerate(points):
        nextstates={}
        bit=slots[step]['bit']
        for written,(masks,bought,value) in hypotheses.items():
            cnt=list(c)
            for q,(day,partial,full) in enumerate(pairs):
                if written>>q&1:
                    assert day<65+2*step
                    cnt[bins.index(partial)]-=1
                    cnt[bins.index(full)]+=1
            visited.add(tuple(cnt))
            evaluations+=1
            p=posterior(tuple(cnt),False)['law'][1+first]
            buy=10.5*p*(HI-LO)/GRID-.4>1e-10
            if buy:
                bought|=1<<step
                value+=slots[step]['gain']
            if buy and bit:
                nextstates[written|bit]=([x for x in masks if x&bit],bought,value)
                masks=[x for x in masks if not x&bit]
            nextstates[written]=(masks,bought,value)
        hypotheses=nextstates
    assert evaluations==r['evaluations'] and len(visited)==r['states']
    assert sum(len(v[0]) for v in hypotheses.values())==size
    for retained,(members,actions,reward) in hypotheses.items():
        assert members
        for mask in members:
            assert (memory[mask],choices[mask],credits[mask])==(retained,actions,reward)
    for m,mask in [('masked',0),('support',size-1)]:
        actual=trace(f'native/{i}-{k}-{m}.json.gz')
        assert choices[mask]==sum((json.loads(d['admission'])['plan']['action']//2)<<j
                 for j,d in enumerate(actual['days'][1::2]))
        assert credits[mask]==actual['saved']['gainTenths']
    effects=[]
    for j,(date,_,_) in enumerate(pairs):
        bit=1<<j
        totals=[0]*n
        changed=positive=negative=0
        for u in range(size):
            if u&bit:continue
            v=u|bit
            diff=credits[v]-credits[u]
            if choices[u]!=choices[v]:
                changed+=1
                assert memory[v]&bit
                # Equal up through the acquisition that made this bit available.
                assert not ((choices[u]^choices[v])&((1<<((date-65)//2+1))-1))
            else:assert not diff
            totals[u.bit_count()]+=diff
            positive+=diff>0
            negative+=diff<0
        phi=sum(Fraction(z,n*comb(n-1,j)) for j,z in enumerate(totals))
        effects.append(dict(index=date,change=changed,positive=positive,negative=negative,
                            oneLess=credits[-1]-credits[(size-1)^bit],
                            shapleyTenths=[phi.numerator,phi.denominator]))
    total=credits[-1]-credits[0]
    assert sum(Fraction(*v['shapleyTenths']) for v in effects)==total
    def minimal(goal):
        return min((m for m in range(size) if goal(m)),key=lambda m:(m.bit_count(),m))
    same=minimal(lambda m:choices[m]==choices[-1])
    maxvalue=max(credits)
    best=minimal(lambda m:credits[m]==maxvalue)
    def decode(mask):return [x[0] for j,x in enumerate(pairs) if mask>>j&1]
    def summarize(mask):
        action=choices[mask]
        hits=sum(int(bool(action>>j&1) and s['gain']==101) for j,s in enumerate(slots))
        return dict(permissions=decode(mask),writes=decode(memory[mask]),reads=action.bit_count(),
                    rescued=hits,tenths=credits[mask])
    countsByTime=[]
    boundary=0
    for step in range(17):
        if step and slots[step-1]['bit']:boundary|=slots[step-1]['bit']
        countsByTime.append(dict(firstSlots=step,retainEarly=credits[boundary],retainLate=credits[boundary^(size-1)]))
    assert countsByTime[0]['retainEarly']==credits[0] and countsByTime[-1]['retainEarly']==credits[-1]
    return dict(source=i,panel=k,permissions=size,retainedStates=len(hypotheses),
        actions=len(set(choices)),observations=n,admissions=evaluations,distinct=len(visited),
        masked=summarize(0),support=summarize(size-1),smallest=summarize(same),best=summarize(best),
        effects=effects,timing=countsByTime,delta=total,minimum=min(credits),maximum=maxvalue)


def main():
    with gzip.open(HERE/'coalitions.jsonl.gz') as f:rows=list(map(json.loads,f))
    assert len(rows)==36
    with ProcessPoolExecutor(4) as workers:details=list(workers.map(explain,enumerate(rows)))
    effects=[e for x in details for e in x['effects']]
    summary={key:sum(x[key] for x in details) for key in
             ['permissions','retainedStates','actions','observations','admissions','distinct','delta']}
    summary.update(pivotal=sum(e['change']>0 for e in effects),
        signFlip=sum(e['positive']>0 and e['negative']>0 for e in effects),
        missed=sum(e['change']>0 and not e['oneLess'] for e in effects),
        oneLess=sum(e['oneLess'] for e in effects),
        fullWrites=sum(len(x['support']['writes']) for x in details),
        smallest=sum(len(x['smallest']['permissions']) for x in details),
        better=sum(x['maximum']>x['support']['tenths'] for x in details))
    print(summary)
    assert summary['delta']==round(10*read(SOURCE/'result.json')['diffs']['masked']['delta']['logical'])
    output=dict(postHoc=True,unit='tenths',promotion=False,summary=summary,paths=details,
          schedule=[dict(firstSlots=j,**{s:sum(z['timing'][j][s]-z['masked']['tenths'] for z in details)
                    for s in ('retainEarly','retainLate')}) for j in range(17)])
    p=HERE/'credit.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',newline='\n') as f:json.dump(output,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(p),output)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

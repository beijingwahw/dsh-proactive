"""Post hoc on exogenous trajectories. One read, law locked, 30 nonterminal interventions.
Only after scoring is the unobserved file exposed to the replay. No machine-cost OPE.
"""
from collections import Counter,defaultdict
from fractions import Fraction as F
import json
import sys
from verify import HERE,load_cases,check
from temporal import describe,plan,best,CUT


def replay(case,score):
    y=[tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    # Reconstruct the common eight training decisions from independently
    # scored receipts, avoiding the ABI's conditional forecasting internals.
    import gzip
    with gzip.open(HERE/'traces'/(case['key']+'-passive.json.gz')) as f:
        tape=json.load(f)['state']['records']
    trained=[[],[]]
    for t,r in enumerate(tape[:8]):
        j=int(r['decision']['chosenModel'][1])
        trained[j].append((t,y[t][j]))
    def execute(pay=None,control='full'):
        hist=[list(h) for h in trained]
        hit=[];acts=[];prices=[];pred=[];peaks=[1.,1.]
        for t in range(8,24):
            if control=='reset':hist=[[],[]]
            tick=8 if control=='frozen' else t
            desc,p=describe(hist,tick,'safe',[])
            for j in range(2):peaks[j]=max(peaks[j],desc['arms'][j]['peak'])
            j=int(case['draws'][t][1]>=CUT[best(p)])
            if pay is None and control=='full':
                row=tape[t]
                assert j==int(row['decision']['chosenModel'][1])
                check(row['priorDecision']['predictions'],dict(zip(['s0','s1'],p)))
                _,quote,_,_=plan(hist,t,'safe',24-t,p)
                prices.append(quote['netByScope'])
            acts.append(j)
            hit.append(y[t][j])
            pred.append(sum((a-b)**2 for a,b in zip(p,y[t]))/2)
            if control!='frozen':
                hist[1-j if control=='shuffled' else j].append((t,y[t][j]))
            if pay==(t-8,1-j):hist[1-j].append((t,y[t][1-j]))
        return dict(hits=sum(hit),outcomes=hit,actions=acts,quotes=prices,peak=peaks,brier=sum(pred)/16)
    blind=execute()
    assert blind['hits']==score['arms']['passive']['eval']['hits']
    controls={k:execute(control=k) for k in ('frozen','reset','shuffled')}
    options=[]
    for t in range(15):
        for j in (0,1):
            candidate=execute((t,j))
            assert candidate['actions'][:t+1]==blind['actions'][:t+1]
            a,b,p=blind['quotes'][t][j]
            lift=[x-y for x,y in zip(candidate['outcomes'],blind['outcomes'])]
            if j==blind['actions'][t]:assert not any(lift)
            options.append(dict(at=t,scope=j,extra=j!=blind['actions'][t],lower=min(a,b),
                 upper=max(a,b),product=p,nextLift=lift[t+1],totalLift=sum(lift),net=10.5*sum(lift)-.4))
    def price(row):
        return row['lower']
    recommendation=next((row for row in options if price(row)>1e-12 and
        row['scope']==best([min(v[:2]) for v in blind['quotes'][row['at']]])),None)
    paired=score['pairs']
    assert (None if not recommendation else recommendation['at'])==paired['readAt']
    if recommendation:
        assert recommendation['totalLift']==paired['delta']
        assert execute((recommendation['at'],recommendation['scope']))['actions']==score['arms']['safe']['choices']
    else:
        assert blind['actions']==score['arms']['safe']['choices']
    high=max(options,key=lambda r:r['net'])
    return dict(key=case['key'],cohort=case['cohort'],blind=blind,controls=controls,
                interventions=options,oracle=max(0.,high['net']),largestQuote=max(map(price,options)),
                best=high if high['net']>0 else None,chosen=recommendation)


def group(rows):
    opts=[q for r in rows for q in r['interventions'] if q['extra']]
    points=Counter()
    for q in opts:
        points['opportunities']+=1
        points['positiveProduct']+=q['product']>1e-12
        points['positiveUpper']+=q['upper']>1e-12
        points['positiveLower']+=q['lower']>1e-12
        points['improvedNow']+=q['nextLift']>0
        points['improvedLaterOnly']+=q['nextLift']==0 and q['totalLift']>0
        points['profitable']+=q['net']>0
        points['harmful']+=q['totalLift']<0
    assert len(opts)==15*len(rows)
    return dict(**points,pathsWithOpportunity=sum(x['oracle']>0 for x in rows),
        bestWithHindsight=sum(x['oracle'] for x in rows),highestMinimum=max(x['largestQuote'] for x in rows),
        peak=max(max(x['blind']['peak']) for x in rows),
        passive=sum(x['blind']['hits'] for x in rows),
        **{k:sum(x['controls'][k]['hits'] for x in rows) for k in ('frozen','reset','shuffled')})


def crossings(limit=24):
    # Exact enumeration compressed by (wins, last result, number of flips).
    # Already-crossed paths need not be enumerated beyond their first hit.
    states={(0,0,0):1,(1,1,0):1}
    table=[]
    for n in range(2,limit+1):
        after=defaultdict(int)
        stops=defaultdict(int)
        for (w,last,f),cnt in states.items():
            for y in (0,1):
                k=w+y
                g=f+(y!=last)
                a=n-1-g
                # Exact E >= 20 using the mixture numerator and profile denominator.
                if (15**a+15**g)*n**n>=80*(16**(n-1))*(k**k)*((n-k)**(n-k)):
                    stops[k,g]+=cnt
                else:
                    after[k,y,g]+=cnt
        states=after
        for (w,g),count in sorted(stops.items()):
            table.append([n,w,g,count])
        assert sum(states.values())+sum(c*2**(n-t) for t,_,_,c in table)==2**n
    def iid(p):
        val=sum(cnt*p**w*(1-p)**(n-w) for n,w,_,cnt in table)
        assert val<=F(1,20)
        return float(val)
    def markov(s):
        return float(sum(cnt*F(1,2)*s**(n-g-1)*(1-s)**g for n,_,g,cnt in table))
    return dict(firstCrossingCounts=table,continuousTicks=limit,
        iid={str(i)+'/20':iid(F(i,20)) for i in range(21)},
        markov={str(i)+'/16':markov(F(i,16)) for i in (1,2,8,14,15)})


def evaluate():
    _,cases,_=load_cases()
    scores=json.loads((HERE/'scores.json').read_bytes())
    paths=[]
    for c,r in zip(cases,scores['paths'],strict=True):
        assert r['key']==c['key']
        paths.append(replay(c,r))
    return dict(classification='post hoc fixed input and evaluation draws, with hindsight, no hardware charges or OPE',
        crossing={str(n):crossings(n) for n in (8,16,24)},
        cohorts={k:group([x for x in paths if x['cohort']==k]) for k in sorted(scores['cohorts'])},paths=paths)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    data=evaluate()
    out=HERE/'opportunities.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(data,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==data
    for k,v in data['cohorts'].items():print(k,v)

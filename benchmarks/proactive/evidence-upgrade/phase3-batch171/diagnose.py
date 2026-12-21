"""Hold each factual mixture history fixed and replace only its current weight."""
from statistics import median
import gzip,json,sys
from score_router import BASE,HERE,read,solve,execute,check


def main():
    weights=[]
    changed=selected=opened=divergent=aligned=delta=0
    affected=set()
    with gzip.open(HERE/'paths.jsonl.gz','rb') as file:
        for raw in file:
            panel=json.loads(raw)
            b,k=panel['batch'],panel['k']
            cases=read(BASE/f'phase3-batch{b}/inputs.json')['cases'][k::4]
            mixed=panel['records']['mixture']
            equal=panel['records']['equal']
            used=False
            for i,(r,e) in enumerate(zip(mixed,equal,strict=True),64):
                opened+=1
                divergent+=int(r['actions']!=e['actions'])
                weights.extend(z['weight'] for z in r['experts'])
                if any(abs(z['weight']-.5)>1e-10 for z in r['experts']):aligned+=1
                law=[[(x+y)/2 for x,y in zip(z['direct'],z['paired'],strict=True)] for z in r['experts']]
                w=solve([[[p/4]*4 for p in q] for q in law],1,not used,False,(i-32)%len(cases))
                a=w['candidates'][w['chosen']]['actions']
                observed=r['actions']
                if a!=observed:
                    affected.add(b)
                    changed+=1
                    selected+=int([v>=2 for v in a]!=[v>=2 for v in observed])
                    def reward(actions):
                        outcomes=execute(cases,i,actions)
                        return 105*sum(hit for s,hit,z in outcomes)-4*int(max(actions)>=2)
                    delta+=reward(observed)-reward(a)
                used=not i%2 and max(observed)>=2
    report=dict(days=opened,nonUniform=aligned,decisions=len(weights),min=min(weights),median=median(weights),
        max=max(weights),outsideMiddleHalf=sum(abs(w-.5)>.25 for w in weights),
        changed=changed,changedSelection=selected,batches=sorted(affected),immediate=delta/10,
        pathDifferences=divergent,postHoc=True,metered=False)
    print(report)
    if sys.argv[1:]==['--record']:
        with (HERE/'diagnosis.json').open('x',newline='\n') as f:json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(HERE/'diagnosis.json'),report)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

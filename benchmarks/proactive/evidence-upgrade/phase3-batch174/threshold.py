"""Post-hoc attribution of changes to forecasts, actions and verified results."""
from score174 import HERE,read,check
import sys,json

def main():
    result={}
    for m in ('wait-frozen','wait-masked','wait-shuffle','never','opening'):
        rows=[]
        for k in range(4):
            def days(x):return read(HERE/f'native/{k}-{x}.json.gz')['days']
            counts=dict(incidents=0,changedForecast=0,changedOrder=0,changedQuote=0,changedSelection=0,
                        changedResult=0,won=0,lost=0)
            for l,r in zip(days('wait'),days(m),strict=True):
                a,b=(json.loads(w['admission']) for w in (l,r))
                for j,(left,right) in enumerate(zip(l['windows'],r['windows'],strict=True)):
                    x,y=[w['saved']['records'][0] for w in (left,right)]
                    h,v=(z['verdict']['goalAchieved'] for z in [x,y])
                    counts['incidents']+=1
                    counts['changedForecast']+=int(a['laws'][j]!=b['laws'][j])
                    counts['changedOrder']+=int(a['actions'][j]%2!=b['actions'][j]%2)
                    counts['changedQuote']+=int(a['actions'][j]!=b['actions'][j])
                    counts['changedSelection']+=int(x['decision']['chosenModel']!=y['decision']['chosenModel'])
                    counts['changedResult']+=int(h!=v)
                    counts['won']+=int(h>v)
                    counts['lost']+=int(h<v)
            rows.append(counts)
        result[m]={j:sum(r[j] for r in rows) for j in rows[0]}
    p=HERE/'threshold.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',newline='\n') as f:json.dump(result,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(json.loads(p.read_bytes()),result)
    print(result['wait-frozen'],result['never'])


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

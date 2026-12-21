"""Post hoc path contrasts. The common direct history is checked by score175.py."""
from score175 import HERE,read,check
from collections import Counter
import json,sys
from math import fsum

def main():
    result=read(HERE/'result.json')
    groups=result['groups']
    report={}
    for mode in ['temporal','smooth','masked','blind','fixed-price','never']:
        tally=Counter(dict(added=0,removed=0,gained=0,missed=0,firstDisagreement=0,unchanged=0))
        rows=[]
        for g in groups:
            first=None
            for x,y in zip(g['paths']['support'],g['paths'][mode],strict=True):
                assert x['first']==y['first'] and x['index']==y['index']
                if x['paid']==y['paid']:
                    assert x['reward']==y['reward'] and x['selected']==y['selected']
                    tally['unchanged']+=1
                    continue
                if first is None:
                    first=x['index']
                    tally['firstDisagreement']+=1
                tally['added' if x['paid'] else 'removed']+=1
                tally['gained']+=x['lift']
                tally['missed']+=y['lift']
                delta=x['reward']-y['reward']
                rows.append(dict(source=g['source'],panel=g['panel'],index=x['index'],
                     own=x['gain'],reference=y['gain'],rewardDelta=delta/10))
        assert len(rows)+tally['unchanged']==1152
        value=(105*(tally['gained']-tally['missed'])-4*(tally['added']-tally['removed']))/10
        assert abs(fsum(r['rewardDelta'] for r in rows)-value)<1e-8
        assert abs(result['diffs'][mode]['delta']['logical']-value)<1e-8
        report[mode]=dict(**tally,logical=value,events=rows)
        print(mode,dict(tally),value)
    p=HERE/'attribution.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(p),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()

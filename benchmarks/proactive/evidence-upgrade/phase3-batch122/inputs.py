from source import HERE, PROTOCOL, protocol, observations, series
from fit import sha
import json

EXTRA='da0d4c1436ca9ebab56d0c528c99854306bd3d6150526ed39fad5fddc8245356'

def materialize():
    spec=protocol()
    data=(HERE/'horizon.json').read_bytes()
    assert sha(data)==EXTRA
    horizon=json.loads(data)
    assert horizon['protocol']==PROTOCOL and horizon['arms']==spec['arms']+['long','longmasked']
    days=observations(spec['source'])
    assert len(days)==160 and [r['day'] for r in days]==sorted({r['day'] for r in days})
    assert len(spec['cases'])==len({x['key'] for x in spec['cases']})==30
    cases=[]
    for i,c in enumerate(spec['cases']):
        assert c['order']==i%2 and c['block']==i//6 and c['pair']==[[0,1],[0,2],[1,2]][i//2%3]
        assert len(c['draws'])==24 and all(len(d)==2 and all(type(u) is int and 0<=u<2**48 for u in d) for d in c['draws'])
        if c['order']:assert c['draws']==cases[-1]['draws']
        raw=series(c,days)
        lo=c['block']*32
        for k,j in enumerate(c['pair']):
            v=sorted(d['values'][j] for d in days[lo:lo+8])
            assert [x[k] for x in raw]==[2000*d['values'][j]//(v[3]+v[4]) for d in days[lo+8:lo+32]]
        cases.append(dict(key=c['key'],draws=c['draws'],values=[r[::-1] if c['order'] else r for r in raw]))
    return dict(protocol=PROTOCOL,extra=EXTRA,arms=horizon['arms'],budget=spec['budget'],train=8,evaluate=16,cases=cases)

if __name__=='__main__':
    with (HERE/'inputs.json').open('x',newline='\n') as f:json.dump(materialize(),f,separators=(',',':'))
    print(sha((HERE/'inputs.json').read_bytes()))

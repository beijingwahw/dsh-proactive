"""Post-hoc accounting only. Compare proposals on gate histories with
the independently executed track paths. Never feed oracle labels back.
"""
from collections import Counter
from pathlib import Path
import gzip, json, sys
HERE=Path(__file__).resolve().parent
def read(name):return json.loads((HERE/name).read_bytes())


def grade():
    stats=read('scores.json')
    inputs=read('inputs.json')
    pool=Counter()
    groups={}
    paths=[]
    for row,c in zip(stats['paths'],inputs['cases'],strict=True):
        assert row['key']==c['key']
        scores=row['scores']
        g=scores['gate']
        f=scores['frozen']
        track=scores['track']
        with gzip.open(HERE/'traces'/(row['key']+'-gate.json.gz')) as file:trace=json.load(file)
        b=Counter()
        changes=[]
        for (i,capital,prop,allow) in g['events']:
            if i%4==0:continue
            receipt=json.loads(trace['windows'][i]['receipt'])
            a=receipt['comparison']['reference']
            y=[int(0<=n<=1000) for n in c['values'][i]]
            draw=c['draws'][i][1]
            role=a^int(draw>=19*(2**48)//20)
            assert f['path'][i][2]==role
            assert g['path'][i][2]==role^int(allow)
            current=g['path'][i][3]
            other=track['path'][i][3]
            assert current==y[role^int(allow)]
            one=y[role^int(prop)]
            # Recompute what the exact ungated ranker would do from the
            # same posterior. A strict tie stays with the training role.
            shadow=receipt['comparison']['shadow']
            assert prop==(shadow[a+1]-shadow[2-a]>1e-12)
            if prop and not allow:
                assert capital<10
                delta=one-current
                changes.append([i,capital,delta])
                b['blocked']+=1
                b['missed' if delta>0 else 'avoided' if delta<0 else 'neutral']+=1
                b['conditional']+=(2*(19*(2**48)//20)/2**48-1)*(y[1-a]-y[a])
            b['ownPath']+=one-current
            b['history']+=other-one
            b['gap']+=other-current
            b['trackDifferent']+=int(track['path'][i][2]!=(role^int(prop)))
        assert b['missed']-b['avoided']==b['ownPath']
        assert b['ownPath']+b['history']==b['gap']
        assert b['gap']==track['eval']['unpaidGoals']-g['eval']['unpaidGoals']
        groups.setdefault(row['source'],Counter()).update(b)
        paths.append(dict(key=row['key'],blocked=changes,stats=b))
        pool.update(b)
    assert pool['gap']==stats['pooled']['track']['unpaidGoals']-stats['pooled']['gate']['unpaidGoals']
    return dict(postHoc=True,scope='fixed-files, matched draws, one action on logged gate history',
        policyReturnClaimed=False,pool=pool,bySource={str(k):v for k,v in groups.items()},paths=paths)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=grade()
    print(result['pool'],result['bySource'])
    if sys.argv[1:]==['--record']:
        with (HERE/'opportunities.json').open('x') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and read('opportunities.json')==result

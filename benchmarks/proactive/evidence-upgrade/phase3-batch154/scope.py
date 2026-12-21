"""Post-hoc sensitivity to removing whole streams. Reallocate the slot each
day, including any resulting change of history. No labels fed to planner."""
from score import read,emit,check
from results import regenerate,fields
from math import fsum

def grade():
    data=read('inputs')
    scored=read('scores')
    scope=read('results')['scope']
    clean=[i for i in data['eligible'] if not any(scope[str(i)][k] for k in ['training','previous','peers','unknown'])]
    modes=['myopic','marginal','full','blind','round','free','retain','erase']
    subsets={'all':data['eligible'],'clean':clean}
    subsets.update({f'omit-{i}':[s for s in data['eligible'] if s!=i] for i in data['eligible']})
    out={}
    for key,ids in subsets.items():
        if not ids:continue
        rows=[]
        for k in range(4):
            cases=[c for i,c in zip(data['eligible'],data['cases'][k::4],strict=True) if i in ids]
            x={m:regenerate(cases,m,-1,{}) for m in modes}
            if key=='all':
                for m in modes:check({f:scored['panels'][k][m][f] for f in fields},x[m])
            rows.append(x)
        totals={m:{f:round(fsum(x[m][f] for x in rows),6) for f in fields} for m in modes}
        effects={l+'-'+r:{f:round(totals[l][f]-totals[r][f],6) for f in ['hits','last','logical','late']}
                 for l,r in [('myopic','marginal'),('full','blind'),('full','myopic'),('myopic','round'),('retain','erase')]}
        out[key]=dict(ids=ids,totals=totals,effects=effects)
        print(key,'hits',*[e['hits'] for e in effects.values()])
    return dict(postHoc=True,subsets=out)

if __name__=='__main__':emit('scope',grade())


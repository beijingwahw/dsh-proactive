"""Independent fit from distinct original training-time settlement statuses."""
from collections import Counter

def weekly(w,history,price,ordinal):
    names=sorted(c['name'] for c in w['candidates'])
    successes,total=Counter(),Counter()
    local={n:[] for n in names}
    for h in history:
        if h['eval'] or h['name'] not in local:continue
        n=h['name'];total[n]+=1
        successes[n]+=int(h['status']=='excluded')
        local[n].append([h['id'],h['id']])
    forecast={n:(1+successes[n])/(2+total[n]) for n in names}
    top=min(names,key=lambda n:(-forecast[n],n))
    choice=(top if forecast[top]>price+1e-12 else '@skip') if w['evaluation'] else min(names,key=lambda n:(total[n],n))
    forecast['@skip']=0
    return choice,('frozen-frequency' if w['evaluation'] else 'training'),forecast,[],local

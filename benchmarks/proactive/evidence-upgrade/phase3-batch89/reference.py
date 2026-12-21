"""An independent blind reviewer knows its public itinerary and its declared prior of one third."""
def erased_triage(w, history):
    counts={c['name']:sum(r['name']==c['name'] for r in history) for c in w['candidates']}
    scores={}
    for name,count in counts.items():
        visits=sum(name in r['offered'] for r in history)
        scores[name]=(1/3 + (1+visits)/(4*(len(history)+2)*(1+min(count,6)))) if w['evaluation'] else -count
    best=None
    for n in sorted(counts):
        if best is None or scores[n]>scores[best]+1e-12:best=n
    return best,{n:1/3 for n in counts},scores,[],{n:[] for n in counts}


def erased_weekly(w, history, price, ordinal):
    names=sorted(c['name'] for c in w['candidates'])
    least=min(names,key=lambda name:(sum(r['name']==name for r in history),name))
    if not w['evaluation']:choice,reason=least,'training'
    elif 1/3 > price+1e-12:choice,reason=names[0],'positive-margin'
    elif ordinal%8==0 and w['remaining']>4:choice,reason=least,'probe'
    else:choice,reason='@skip','price'
    return choice,reason,{'@skip':0,**{n:1/3 for n in names}},[],{n:[] for n in names}

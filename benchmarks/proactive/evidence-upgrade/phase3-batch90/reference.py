"""Use the separately tested blind and frozen references, and an identity-free pooled control."""
def control(w,history,arm,price,ordinal):
    if arm=='erased':
        from mask_reference import erased_weekly
        return erased_weekly(w,history,price,ordinal)
    from frequency_reference import weekly
    result=weekly(w,history,price,ordinal)
    if arm=='frequency':return result
    assert arm=='pooled-frequency'
    names=sorted(c['name'] for c in w['candidates']);rows=[h for h in history if not h['eval']]
    p=(1+sum(h['status']=='excluded' for h in rows))/(2+len(rows))
    if w['evaluation']:choice,reason=(names[0] if p>price+1e-12 else '@skip'),'pooled-frequency'
    else:choice,reason=result[:2]
    return choice,reason,{'@skip':0,**dict.fromkeys(names,p)},[[r['id'],r['id']] for r in rows],{n:[] for n in names}

"""Post-hoc controls for the content and age of the evidence; no new tool executions."""
import json
from pathlib import Path
from score import here, protocol, data, study, decode, unpack, skip, label


def diagnose():
    scored=study(here/'runs')
    report={}
    for provider in protocol['streams']:
        report[provider]={}
        for price in protocol['prices']:
            cell=scored['cells'][provider][str(price)]
            run=unpack(here/'runs'/f'{provider}-{price}-probe.json.gz')
            historical={};trained={};fixed=[];differences=[];afterUpdate=0;bitsChanged=0;matchCount=0
            trainingEnds=False
            for item in run['records']:
                r=json.loads(decode(item['raw']));d=r['decision'];ctx=d['context'];win=ctx['window']
                names=[c['name'] for c in win['candidates']];chosen=d['chosenModel']
                g=json.loads(decode(item['goal'])) if item['goal'] else None
                if win['evaluation']:
                    trainingEnds=True
                    def hit_rate(name):
                        # Fixed two pseudo-observations and only that consumer's paid training outcomes.
                        positives,total=trained.get(name,(0,0))
                        return (1+positives)/(2+total)
                    priority=min(names,key=lambda name:(-hit_rate(name),name))
                    baseline=priority if hit_rate(priority)>price+1e-12 else skip
                    if baseline==skip:utility=0
                    else:
                        ref=next(c for c in win['candidates'] if c['name']==baseline)
                        manifest=json.loads(decode(data['members'][baseline+'@'+ref['version']]['bytes']))
                        utility=int(label(manifest.get('dependencies',{}).get(provider),win['version'])=='excluded')-price
                    fixed.append(dict(week=win['index'],chosen=baseline,net=utility))
                    # Paired record-level diagnostic: replace historical content by its original binary outcome.
                    refs=ctx['globalOrigins']
                    prior=(1+sum(historical[origin]['bit'] for _,origin in refs))/(3+len(refs))
                    preds={}
                    for c in win['candidates']:
                        numerator,weight=2*prior,2
                        for slot,origin in ctx['localOrigins'][c['name']]:
                            w=1+int(historical[slot]['major']==c['version'].split('.')[0])
                            numerator+=w*historical[origin]['bit'];weight+=w
                        preds[c['name']]=numerator/weight
                    if any(abs(preds[n]-d['predictions'][n])>1e-12 for n in names):
                        bitsChanged+=1
                    best=min(names,key=lambda n:(-preds[n],n))
                    if preds[best]<=price+1e-12:
                        if ctx['ordinal']%8==0 and win['remaining']>4:
                            best=min(names,key=lambda n:(sum(h['name']==n for h in historical.values()),n))
                        else:best=skip
                    if best==chosen:matchCount+=1
                    else:differences.append(dict(week=win['index'],binary=best,actual=chosen))
                    afterUpdate+=any(historical[o]['eval'] for _,o in refs)
                elif g:
                    assert not trainingEnds
                    n=chosen;pos,total=trained.get(n,(0,0))
                    trained[n]=(pos+int(g['status']=='excluded'),total+1)
                if g:
                    historical[d['id']]=dict(bit=int(g['status']=='excluded'),major=g['ref']['version'].split('.')[0],
                                             name=chosen,eval=win['evaluation'])
            t=cell['arms']['probe']['trace']
            # If the exact action was executed in any preregistered arm, validate its realized utility against that receipt.
            # Off-path payoffs for the other fixed-rule choices are manifest-based simulation.
            factual=0;staticDiff=0
            for j,f in enumerate(fixed):
                draws=[v['trace'][j] for v in cell['arms'].values() if v['trace'][j]['choice']==f['chosen']]
                if draws:
                    assert all(a['net']==f['net'] for a in draws)
                    factual+=1
                staticDiff+=int(f['chosen']!=t[j]['choice'])
            report[provider][str(price)]=dict(weeks=len(t),lookupTrainingCounts={k:list(v) for k,v in trained.items()},
                lookupNet=sum(x['net'] for x in fixed),lookupReads=sum(x['chosen']!=skip for x in fixed),
                lookupAgreesWithPaidOrSkipReceipts=factual,lookupChoicesDifferentFromProbe=staticDiff,
                originalBinaryFeedback=dict(matchedChoices=matchCount,changedForecastWindows=bitsChanged,
                    pastEvaluationDataAvailable=afterUpdate,differentChoices=differences))
    return dict(design='post-hoc frozen beta-smoothed consumer lookup; binary substitution on original histories',cells=report)


if __name__=='__main__':
    result=diagnose();p=here/'diagnosis.json'
    if p.exists():assert json.loads(p.read_bytes())==result
    else:
        with p.open('x',encoding='utf8',newline='\n') as out:
            out.write(json.dumps(result,indent=2,default=list)+'\n')
    for n,r in result['cells'].items():
        for price,c in r.items():
            print(n,price,c['lookupNet'],c['lookupReads'],c['lookupAgreesWithPaidOrSkipReceipts'],c['originalBinaryFeedback'])

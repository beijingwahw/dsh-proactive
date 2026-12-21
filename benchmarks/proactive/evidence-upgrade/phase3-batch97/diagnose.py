"""Secondary whole-path attribution and reference-policy baselines. Kept outside the registered gate."""
from pathlib import Path
import gzip
import json
import runpy
import sqlite3

here=Path(__file__).resolve().parent
g=runpy.run_path(str(here/'grade.py'))
cutoff,price,corpus,skip=g['cutoff'],g['price'],g['corpus'],g['skip']
window,verified,plan,classify=g['window'],g['verified'],g['plan'],g['classify']


def decisions(root,provider):
    db=sqlite3.connect(':memory:')
    db.deserialize(gzip.decompress((root/'ledger.sqlite.gz').read_bytes()))
    try:
        return {at:json.loads(raw) for at,raw in db.execute(
            'SELECT at,receipt FROM decisions WHERE tenant=? AND provider=? ORDER BY at',('replication',provider))}
    finally: db.close()


def replay(provider,windows,history,arm,probe=False):
    facts=list(history)
    actions=[]
    measures=dict(net=0,evaluationNet=0,reads=0,excluded=0)
    for row in windows:
        choice,_,forecast,*_=plan(window(row),facts,arm,price,0,classify)
        if probe and choice==skip and facts and arm not in ('always','never'):
            prior=max(int(f['upstream'].split('.')[0]) for f in facts)
            if int(row['version'].split('.')[0])>prior:
                choice=min((n for n,_ in row['candidates']),key=lambda n:(-forecast[n],n))
        actions.append(choice)
        if choice!=skip:
            label=verified(provider,row,choice,'diagnostic/'+str(row['at']))
            label['eval']=row['at']>cutoff
            facts.append(label)
            value=label['hit']-price
            measures['reads']+=1
            measures['excluded']+=label['hit']
            measures['net']+=value
            if label['eval']: measures['evaluationNet']+=value
    return actions,measures


def diagnose(root):
    results={}
    for provider,calendar in corpus['streams'].items():
        ws=[row for row in calendar if row['candidates']]
        base=decisions(root/'priced',provider)
        active=decisions(root/'probe',provider)
        assert set(base)==set(active)=={w['at'] for w in ws}
        controls={}
        for arm in ['range','bit','frozen','reset','shuffled','always','never']:
            choices,controls[arm]=replay(provider,ws,[],arm)
            if arm=='range':
                assert choices==[base[w['at']]['chosenModel'] for w in ws]
        matched={}
        for arm in ['range','bit','frozen','reset','shuffled']:
            choices,matched[arm]=replay(provider,ws,[],arm,probe=True)
            if arm=='range':
                assert choices==[active[w['at']]['chosenModel'] for w in ws]
        triggers=[i for i,w in enumerate(ws) if active[w['at']]['context']['reason']=='major-change-probe']
        comparison=None
        if len(triggers)==1:
            i=triggers[0]
            history=[]
            for row in ws[:i]:
                chosen=base[row['at']]['chosenModel']
                assert chosen==active[row['at']]['chosenModel']
                if chosen!=skip:
                    history.append(verified(provider,row,chosen,active[row['at']]['id']))
            row=ws[i]
            seen=active[row['at']]
            assert base[row['at']]['chosenModel']==skip
            bought=verified(provider,row,seen['chosenModel'],seen['id'])
            comparison=dict(receipt=seen['id'],beforeCutoff=row['at']<=cutoff,consumer=bought['name'],
                originalPrediction=seen['predictions'][bought['name']],range=bought['declaration'],
                version=row['version'],immediateNet=bought['hit']-price)
            for horizon,weeks in [('12weeks',12),('toEnd',None)]:
                ws2=[w for w in ws[i+1:] if weeks is None or w['at']<=row['at']+weeks*g['week']]
                exposed,paid=replay(provider,ws2,history+[bought],'range')
                masked,hidden=replay(provider,ws2,history,'range')
                assert exposed==[active[w['at']]['chosenModel'] for w in ws2]
                assert masked==[base[w['at']]['chosenModel'] for w in ws2]
                comparison[horizon]=dict(windows=len(ws2),differentChoices=sum(a!=b for a,b in zip(exposed,masked,strict=True)),
                    exposedFutureNet=paid['net'],maskedFutureNet=hidden['net'],contentGain=paid['net']-hidden['net'],
                    totalGain=paid['net']-hidden['net']+comparison['immediateNet'])
        results[provider]=dict(controls=controls,withMajorProbe=matched,singleIntervention=comparison)
    return results


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(diagnose(here),indent=2))

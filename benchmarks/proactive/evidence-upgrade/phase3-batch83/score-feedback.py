"""Post-hoc diagnosis. Compare observed contexts and feasible choices on the two cohorts."""
import argparse
import json
from pathlib import Path
import score

core,here=score.core,score.here
def diagnostic(folder,runs,arms):
    core.here=folder
    by_panel={}
    for panel in json.loads((folder/'protocol.json').read_bytes())['panels']:
        frames=core.frames_for(panel)
        decisions={}
        metrics={}
        for arm in arms:
            run=core.unpack(runs/(panel['id']+'-'+arm+'.json.gz'))
            m=score.score(run,panel,arm,frames)
            assert m['budgetPass']
            metrics[arm]={k:m[k] for k in ('yes','no','missing','early','cold','unusedEarly','verifiedCountMAE')}
            metrics[arm]['cost']=m['cost']['1']
            decisions[arm]=[row['advance']['decision'] for row in run['records']]
            if arm=='yield':
                labels=score.observed(frames,run['records'])
        pairs=list(zip(decisions['yield'],decisions['public']))
        train=score.protocol['train']
        mismatches=[]
        action_diff=[]
        prediction_diff=[]
        for i,(a,b) in enumerate(pairs):
            p=a['context']['forecast'];q=b['context']['forecast']
            if p['group']!=q['group']:mismatches.append(i)
            if i>=train and abs(p['expectedVerified']-q['expectedVerified'])>1e-12:prediction_diff.append(i)
            if i>=train and a['chosenModel']!=b['chosenModel']:action_diff.append(i)
        # Hindsight minimum under the requirement to obtain read evidence
        # at every offer and the same training cache. Each new revision with
        # demand can be prefetched at its first evaluation cutoff.
        warm={f['ref']['digest'] for f in frames[:train] if f['events']}
        required={f['ref']['digest'] for f in frames[train:] if f['events']}-warm
        y=metrics['yield']
        assert y['cost']>=len(required)
        post=range(train,len(frames))
        by_panel[panel['id']]=dict(metrics=metrics,hindsightRequiredReads=len(required),
            trainingOffers=sum(len(r) for r in labels[:train]),trainingMissing=sum(r.count(None) for r in labels[:train]),
            lagGroupChangedWeeks=[frames[i]['week'] for i in mismatches],
            differentPredictedCounts=len(prediction_diff),changedChoices=[frames[i]['week'] for i in action_diff],
            bothCouldBuy=sum(all(d['candidates']==['read','wait'] for d in pairs[i]) for i in post),
            affectedAtCommonChoice=sum(i in mismatches and all(d['candidates']==['read','wait'] for d in pairs[i]) for i in post))
    return by_panel

def run(path):
    previous=here.parent/'phase3-batch82'
    for folder in (here,previous):
        for file,digest in json.loads((folder/'binding.json').read_bytes()).items():
            assert core.sha((folder/file).read_bytes())==digest
    current=core.sha((here/'binding.json').read_bytes())
    parts=['feedback-diagnostic.v1',current,core.sha((previous/'binding.json').read_bytes()),
           core.sha((here/'feedback-replay.mjs').read_bytes()),core.sha((here/'score-feedback.py').read_bytes())]
    core.binding=core.sha(json.dumps(parts,separators=(',',':')).encode())
    older=diagnostic(previous,path,['yield','public'])
    core.binding=current
    main=diagnostic(here,here/'runs',['yield','public'])
    return dict(primary=main,archivedPostHoc=older,archivedBinding=core.sha(json.dumps(parts,separators=(',',':')).encode()))

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'feedback-runs')
    parser.add_argument('--out',type=Path,default=here/'feedback-results.json')
    args=parser.parse_args()
    doc=run(args.runs)
    if args.out.exists():assert doc==json.loads(args.out.read_bytes())
    else:args.out.write_text(json.dumps(doc,indent=2)+'\n',encoding='utf8')
    for cohort in ('primary','archivedPostHoc'):
        for name,data in doc[cohort].items():print(cohort,name,'changed choices',data['changedChoices'],'different groups',len(data['lagGroupChangedWeeks']))

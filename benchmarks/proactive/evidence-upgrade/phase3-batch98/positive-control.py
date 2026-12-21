"""Confirm the branch runner detects a previously verified decision-changing paid observation."""
import json
from pathlib import Path
from grade import here,prior,module
from branches import execute


def check():
    diag=json.loads((prior/'diagnostics.json').read_bytes())['find-up']['singleIntervention']
    paths=execute(prior,dataset=prior,control_receipt=diag['receipt'])
    assert not paths['execa'] and len(paths['find-up'])==1
    event,=paths['find-up']
    assert event['origin']==diag['receipt']
    read,masked,skip=(event['arms'][a] for a in ('exposed','masked','skipped'))
    decisions=module('diagnose').decisions
    for arm,observed in [(read,'probe'),(masked,'priced'),(skip,'priced')]:
        actual=decisions(prior/observed,'find-up')
        for row in arm['decisions']:
            d=row['decision']
            assert d['chosen']==actual[row['at']]['chosenModel']
            assert d['predictions']==actual[row['at']]['predictions']
    changed=sum(x['decision']['chosen']!=y['decision']['chosen'] for x,y in zip(read['decisions'],masked['decisions'],strict=True))
    content=read['futureNet']-masked['futureNet']
    total=read['indexCredit']-read['indexCost']+read['futureNet']-skip['futureNet']
    assert (changed,content,total)==(diag['12weeks']['differentChoices'],diag['12weeks']['contentGain'],diag['12weeks']['totalGain'])
    assert changed==4 and content==1 and total==1.75
    return dict(source='B97 before cutoff, diagnostic only',decision=event['origin'],changed=changed,contentGain=content,totalGain=total)


if __name__=='__main__':
    print(json.dumps(check(),indent=2))

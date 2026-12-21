"""Exploratory census of all complete-horizon candidates. Each event is an individual conditional effect."""
from pathlib import Path
import argparse
import json
import subprocess
import sys
import tempfile

from replay import here, repo, recover, sha


def replace(text,old,new):
    assert text.count(old)==1,old
    return text.replace(old,new)


def stage(root):
    dest=recover(root,with_binding=False)
    f=dest/'run.mjs';s=f.read_text(encoding='utf8')
    s=replace(s,"if(i>=next.audit)strata.push('audit');","strata.push('audit');")
    # The original policy and fork eligibility stay frozen. Only event spacing changes.
    s=replace(s,"    for(const arm of protocol.arms)policies[arm]=","    for(const arm of ['range'])policies[arm]=")
    f.write_bytes(s.encode())
    f=dest/'grade.py';s=f.read_text(encoding='utf8')
    s=replace(s,"registered=protocol['arms']","registered=['range']")
    s=replace(s,"if i>=after and (key=='audit' or endorsed)","if key=='audit' or (i>=after and endorsed)")
    start,stop=s.index('    strata={}'),s.index('\n\ndef study(directory):')
    s=s[:start]+"""    assert len(events)==sum(e['completeHorizon'] for e in offers)
    effects=[e['futureContent'] for e in events]
    return dict(offers=len(offers),events=events,decisions=len(seen[0]),paidAttempts=len(seen[1]),
                changed=sum(bool(e['changedActions']) for e in events),
                positiveFuture=sum(v>0 for v in effects),negativeFuture=sum(v<0 for v in effects),
                positiveImmediate=sum(e['immediateNet']>0 for e in events),
                positiveTotal=sum(e['totalNet']>0 for e in events),
                negativeTotal=sum(e['totalNet']<0 for e in events))
"""+s[stop:]
    f.write_bytes(s.encode())
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['bind','run','score']);args=ap.parse_args()
    with tempfile.TemporaryDirectory(dir=repo/'.verifier-tmp',prefix='all-eligible-') as work:
        dest=stage(Path(work))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'all-binding.json').open('xb') as f:f.write(raw)
        else:
            assert raw==(here/'all-binding.json').read_bytes()
            if args.mode=='run':
                subprocess.run(['node','--import','tsx','run.mjs',here/'all-runs'],cwd=dest,check=True)
            else:
                sys.path.insert(0,str(dest))
                from grade import study
                result=study(here/'all-runs')
                out=here/'all-results.json'
                if out.exists():assert json.loads(out.read_bytes())==result
                else:
                    with out.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
                for provider,v in result.items():print(provider,len(v['events']),{k:x for k,x in v.items() if k!='events'})

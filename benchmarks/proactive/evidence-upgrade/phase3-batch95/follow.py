"""Exploratory follow-up of every strict-loss purchase endorsed on the fresh, frozen range trunk.
Keep the planner's registered 12-week horizon; score later actions separately through the end.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from study import here, legacy, stage


def extended(root):
    dest=stage(root)
    f=dest/'run.mjs';s=f.read_text(encoding='utf8')
    s=legacy.replace(s,'if(!offer || offer.p!==protocol.price || w.remaining<=protocol.horizon)continue;',
        'if(!offer || offer.p>=protocol.price || !(offer.advantage>1e-12) || w.remaining<=protocol.horizon)continue;')
    s=legacy.replace(s,'const end=i+1+protocol.horizon;','const end=windows.length;')
    s=legacy.replace(s,"    for(const arm of protocol.arms)policies[arm]=","    for(const arm of ['range'])policies[arm]=")
    f.write_bytes(s.encode())
    f=dest/'grade.py';s=f.read_text(encoding='utf8')
    s=legacy.replace(s,"registered=protocol['arms']","registered=['range']")
    s=legacy.replace(s,"if not terms or terms['p']!=price:continue",
        "if not terms or terms['p']>=price or terms.get('advantage',0)<=1e-12:continue")
    s=legacy.replace(s,"and terms['p']==price","and terms['p']<price")
    s=legacy.replace(s,"        for key in strata:cursor[key]=end","        for key in strata:cursor[key]=end\n        end=len(calendar)")
    s=legacy.replace(s,"futureDecisions=len(v),changedActions=diffs,",
        """firstHorizonFuture=sum(d['delta'] for d in diffs if d['index']<=i+horizon),
            afterHorizonFuture=sum(d['delta'] for d in diffs if d['index']>i+horizon),
            futureDecisions=len(v),changedActions=diffs,""")
    start,stop=s.index('    strata={}'),s.index('\n\ndef study(directory):')
    s=s[:start]+"""    return dict(offers=offers,events=events,decisions=len(seen[0]),paidAttempts=len(seen[1]))
"""+s[stop:]
    f.write_bytes(s.encode())
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['bind','run','score']);args=ap.parse_args()
    with tempfile.TemporaryDirectory(dir=legacy.repo/'.verifier-tmp',prefix='follow-funded-') as tmp:
        dest=extended(Path(tmp))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'follow-binding.json').open('xb') as f:f.write(raw)
        else:
            assert (here/'follow-binding.json').read_bytes()==raw
            if args.mode=='run':
                subprocess.run(['node','--import','tsx','run.mjs',here/'follow-runs'],cwd=dest,check=True)
            else:
                sys.path.insert(0,str(dest))
                from grade import study
                result=study(here/'follow-runs')
                out=here/'follow-results.json'
                if out.exists():assert json.loads(out.read_bytes())==result
                else:
                    with out.open('x',encoding='utf-8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
                for name,values in result.items():
                    print(name,[(e['index'],e['firstHorizonFuture'],e['afterHorizonFuture'],e['totalNet']) for e in values['events']])

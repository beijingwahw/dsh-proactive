"""Verify repeated masked/frequency runs, then compare with the independently scored original controls."""
import argparse
import base64
import gzip
import json
from pathlib import Path
import subprocess
import sys

here=Path(__file__).resolve().parent
unpack=lambda p:json.loads(gzip.decompress(p.read_bytes()))


def semantic(run):
    sequence={};rows=[]
    for i,item in enumerate(run['records']):
        r=json.loads(base64.b64decode(item['raw'],validate=True))
        d=r['decision'];rid=d.pop('id');ctx=d['context']
        def normalize(pairs):return [[sequence[s],sequence[o]] for s,o in pairs]
        ctx['globalOrigins']=normalize(ctx['globalOrigins'])
        ctx['localOrigins']={n:normalize(v) for n,v in ctx['localOrigins'].items()}
        g=json.loads(base64.b64decode(item['goal'],validate=True)) if item['goal'] else None
        if g:
            g.pop('attempt')
            g.pop('sourceDecision')
        op=r['operation']
        rows.append((d,r['manifest'],g,(op['id'],op['binding'],op['state']) if op else None))
        sequence[rid]=i
    return rows,set(sequence)


def compare(repeats):
    corrected,decisions,pairs={},0,0
    for control,root in [('erased',here/'runs'),('frequency',here/'frequency-runs')]:
        repeat=repeats[control]
        for folder in [root,repeat]:
            subprocess.run([sys.executable,'-B',str(here/'replay.py'),'score','--control',control,'--directory',str(folder.resolve())],check=True,stdout=subprocess.DEVNULL)
        summary=json.loads((root/'results.json').read_bytes())
        corrected[control]={}
        for batch,group in summary.items():
            for file,met in group.items():
                primary=unpack(root/batch/file);other=unpack(repeat/batch/file)
                assert primary['resumed'] and not other['resumed']
                a,ka=semantic(primary);b,kb=semantic(other)
                assert a==b and ka.isdisjoint(kb)
                pairs+=1;decisions+=len(a)
                if batch=='88':
                    t=met['evaluation']
                    corrected[control][file]=dict(net=t['net'],reads=t['reads'],alerts=t['alerts'],budgetPass=met['budgetPass'])
                assert met['budgetPass']
    return dict(runPairs=pairs,matchedDecisions=decisions,corrected=corrected)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('maskedRepeat',type=Path);p.add_argument('frequencyRepeat',type=Path)
    args=p.parse_args();r=compare({'erased':args.maskedRepeat,'frequency':args.frequencyRepeat})
    dest=here/'verification.json'
    if dest.exists():assert json.loads(dest.read_bytes())==r
    else:
        with dest.open('x',encoding='utf8',newline='\n') as out:out.write(json.dumps(r,indent=2)+'\n')
    print(r['runPairs'],r['matchedDecisions'])

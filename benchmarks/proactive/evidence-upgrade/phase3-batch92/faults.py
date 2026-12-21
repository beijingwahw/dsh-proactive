"""Reject mutations on real captured calls even after the journal and settlement copies agree."""
import base64
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from harness import here, repo, stage, sha


def corrupt(run, index, mutate):
    value=copy.deepcopy(run)
    preceding=None
    for i,item in enumerate(value['records']):
        row=json.loads(base64.b64decode(item['raw']))
        row['previous']=preceding
        if i==index:
            mutate(row,item)
        raw=json.dumps(row,ensure_ascii=False,separators=(',',':')).encode()
        item['raw']=base64.b64encode(raw).decode()
        preceding=sha(raw)
        for state in [*value['segments'],value['resumed']]:
            if state and state['count']==i+1:
                state['anchor']=preceding
    value['anchor']=preceding
    return value


def main(staged):
    sys.path.insert(0,str(staged))
    from score import decode, protocol, score, unpack
    def patched_forecast(row,item):
        d=row['decision']
        n=d['chosenModel']
        d['predictions'][n]=(d['predictions'][n]+.5)%1
        item['original']=base64.b64encode(json.dumps(d,separators=(',',':')).encode()).decode()
        row['settled']['decision']=copy.deepcopy(d)
        next(a for a in row['settled']['arms'] if a['modelId']==n)['estimatedProb']=d['predictions'][n]
    for provider in protocol['streams']:
        file=here/'runs'/f'{provider}-0.25-range.json.gz'
        run=unpack(file)
        score(run,provider,'range',.25)
        rows=[json.loads(decode(i['raw'])) for i in run['records']]
        last={}
        target=None
        skipped=None
        for i,r in enumerate(rows):
            d=r['decision'];n=d['chosenModel']
            if d['context']['window']['evaluation']:
                if n=='@skip' and skipped is None:skipped=i
                if n in last and r['manifest']!=rows[last[n]]['manifest'] and target is None:
                    target=i,last[n]
            if r['manifest']:last[n]=i
        i,j=target
        mutations=[
            ('historical manifest reported as current',i,lambda r,_:r.update(manifest=rows[j]['manifest'])),
            ('self-consistent false forecast',i,patched_forecast),
            ('unexecuted review earns reward',skipped,lambda r,_:r['settled'].update(outcome=1,quality=1)),
        ]
        for title,index,edit in mutations:
            assert index is not None
            try:
                score(corrupt(run,index,edit),provider,'range',.25)
            except AssertionError:
                print(provider,'rejected',title)
            else:
                raise AssertionError('accepted '+title)


if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='transport-faults-',dir=repo/'.verifier-tmp') as directory:
        staged=stage(Path(directory))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=staged,check=True)
        assert (staged/'binding.json').read_bytes()==(here/'binding.json').read_bytes()
        main(staged)

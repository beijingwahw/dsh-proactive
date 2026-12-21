"""Fit the frozen source skill only after verifying archived reactive execution."""
import argparse
import importlib.util
import json
import time
from pathlib import Path

here = Path(__file__).resolve().parent
folder = here.parent / 'phase3-batch83'
spec = importlib.util.spec_from_file_location('yield_study', folder / 'score.py')
previous = importlib.util.module_from_spec(spec)
spec.loader.exec_module(previous)
core = previous.core


def groups(frames, labels, stop):
    """Enumerate only intervals whose right boundary is public by week stop."""
    boundaries = [i for i in range(stop + 1) if i == 0 or frames[i]['ref'] != frames[i-1]['ref']]
    context = 'unknown'
    complete = []
    for left, right in zip(boundaries[1:], boundaries[2:]):
        receipts = [g for week in labels[left:right] for g in week]
        hit = next((i-left for i in range(left,right) if frames[i]['events']), None)
        ref = frames[left]['ref']
        identity = core.encode([ref[k] for k in ('name','version','integrity','digest')])
        complete.append(dict(id=identity, start=left, weeks=right-left, first=hit, context=context,
                             goals=[g for g in receipts if g is not None], missing=receipts.count(None)))
        context = 'quiet' if hit is None else 'unresolved' if None in receipts else 'verified'
    return complete, context


def fit():
    core.here = folder
    core.protocol = previous.protocol
    frozen = (folder/'binding.json').read_bytes()
    core.binding = core.sha(frozen)
    for file, digest in json.loads(frozen).items():
        assert core.sha((folder/file).read_bytes()) == digest, file
    target = json.loads((here/'protocol.json').read_bytes())
    target_ids = {p['consumer'] for p in target['panels']}
    archives, paths = [], []
    for panel in previous.protocol['panels']:
        assert panel['consumer'] not in target_ids
        assert all(panel['last'] <= p['first'] for p in target['panels'])
        file = folder/'runs'/(panel['id']+'-reactive.json.gz')
        run = core.unpack(file)
        frames = core.frames_for(panel)
        previous.score(run,panel,'reactive',frames)
        labels = previous.observed(frames,run['records'])
        closed, _ = groups(frames, labels, len(frames)-1)
        paths.extend(closed[-8:])
        purchases = [s['readBytes'] for row in run['records'] for s in [row['advance'], *row['offers']] if 'readBytes' in s]
        archives.append(dict(panel=panel['id'], end=panel['last'], digest=core.sha(file.read_bytes()),
                             archivedBytes=file.stat().st_size, paidReads=len(purchases), paidBytes=sum(purchases),
                             verified=sum(g is not None for week in labels for g in week), selected=min(8,len(closed))))
    assert len({r['id'] for r in paths}) == len(paths)
    return dict(schema='revision-transfer-source.v1',binding=core.binding,archives=archives,paths=paths)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    start, cpu = time.perf_counter(), time.process_time()
    model = fit()
    raw = (json.dumps(model,indent=2,ensure_ascii=False)+'\n').encode()
    destination = here/'source.json'
    if args.check:
        assert destination.read_bytes() == raw
    else:
        with destination.open('xb') as out:
            out.write(raw)
        usage = dict(wallSeconds=time.perf_counter()-start,cpuSeconds=time.process_time()-cpu,
                     artifactBytes=len(raw),archivedRunBytes=sum(p['archivedBytes'] for p in model['archives']))
        (here/'source-resources.json').write_text(json.dumps(usage,indent=2)+'\n',encoding='utf-8')
    print(len(model['paths']), 'closed source revisions',len(raw),'bytes')

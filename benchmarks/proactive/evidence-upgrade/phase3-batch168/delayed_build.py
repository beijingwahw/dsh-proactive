"""Reproduce the original file experiment, adding an explicitly versioned delayed policy."""
from pathlib import Path
from hashlib import sha256
import sys,json
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
OUT=HERE/'delayed'
MODES="['delay-reconcile','delay-learn','delay-both','reconcile','unpaid']"

def source(name):
    raw=(ROOT/name).read_bytes()
    frozen=json.loads((HERE/'freeze.json').read_bytes())[name]
    assert sha256(raw).hexdigest()==frozen or sha256(raw.replace(b'\r\n',b'\n')).hexdigest()==frozen
    return raw.decode().replace('\r\n','\n')

def edit(s,before,after):
    assert s.count(before)==1,before
    return s.replace(before,after)

def main(record):
    if record:OUT.mkdir()
    def put(name,text):
        if record:
            with (OUT/name).open('x',encoding='utf8',newline='\n') as f:f.write(text)
        assert (OUT/name).read_bytes()==text.encode()
    def file(name):return source((HERE/name).relative_to(ROOT).as_posix())
    root='../../../../../src/runtime/'
    trial=source('src/runtime/file-inspection-factorial-trial.ts').replace("from './","from '"+root)
    trial="import { DeferredInspection } from '"+root+"file-inspection-deferred.js';\n"+trial
    trial=edit(trial,'const active = [...treatments,...controls]',"const delayed=['delay-reconcile','delay-learn','delay-both'] as const;\nconst active = [...treatments,...controls,...delayed]")
    trial=edit(trial,'DailyInspection | MatchedInspection;','DailyInspection | MatchedInspection | DeferredInspection;')
    trial=edit(trial,'    if (matched) this.daily',"""    const use = (['reconcile','learn','both'] as const).find(u=>'delay-'+u===this.mode);
    if (use) this.daily=new DeferredInspection(use,this.scope,this.streams,spec.cells,spec.weights);
    else if (matched) this.daily""")
    trial=edit(trial,'version:this.daily instanceof', "version:this.daily instanceof DeferredInspection?'deferred-trial.v1' as const:this.daily instanceof")
    put('trial.ts',trial)
    host=file('experiment.ts').replace('../../../../src/runtime/',root)
    host=edit(host,root+'file-inspection-factorial-trial.js','./trial.js')
    put('experiment.ts',edit(host,'matched-experiment.v1','deferred-experiment.v1'))
    for f in ('run.mjs','restore.mjs'):
        t=file(f).replace('../../../../src/runtime/',root).replace("from './broker.mjs'","from '../broker.mjs'")
        t=t.replace(",import.meta.url)",",new URL('../',import.meta.url))")
        if f=='restore.mjs':t=t.replace("new URL('traces/',new URL('../',import.meta.url))","new URL('traces/',import.meta.url)")
        t=edit(t,'const priorTable=' if f=='run.mjs' else 'const dir=',"data.arms="+MODES+";\n"+('const priorTable=' if f=='run.mjs' else 'const dir='))
        put(f,t)
    print('Checked generated delayed policies against registered host.')

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise RuntimeError('invalid arguments')
    main(bool(sys.argv[1:]))

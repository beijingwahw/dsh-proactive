"""Materialize an isolated, post-hoc build from byte-bound sources.
The only policy intervention masks one or both uses of purchased feedback.
Original program, gates, traces and source bindings remain unchanged."""
from pathlib import Path
from hashlib import sha256
import sys,json
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
OUT=HERE/'variants'
MODES="['release','update','neither']"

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
    policy=source('src/runtime/file-inspection-renewal.ts').replace("from './","from '"+root)
    policy=edit(policy,"['duration','renew','limited','free','force']","['duration','renew','limited','free','force','release','update','neither']")
    policy=policy.replace("this.mode==='duration'","this.duration()").replace("this.mode === 'duration'","this.duration()")
    policy=edit(policy,'  private compute()',"""  private duration() {
    return ['duration','release','update','neither'].includes(this.mode);
  }
  private compute()""")
    policy=edit(policy,"    this.weights[q.stream] = w.qualifies ? branch.pass : branch.fail;","""    if (this.mode !== 'release' && this.mode !== 'neither')
      this.weights[q.stream] = w.qualifies ? branch.pass : branch.fail;""")
    policy=edit(policy,"(w.qualifies ? 0 : unit)","(w.qualifies || this.mode === 'update' || this.mode === 'neither' ? 0 : unit)")
    put('controller.ts',policy)
    trial=source('src/runtime/file-inspection-renewal-trial.ts').replace("from './","from '"+root)
    put('trial.ts',edit(trial,root+'file-inspection-renewal.js','./controller.js'))
    host=file('experiment.ts').replace('../../../../src/runtime/',root)
    host=edit(host,root+'file-inspection-renewal-trial.js','./trial.js')
    put('experiment.ts',edit(host,'renewal-experiment.v1','channel-experiment.v1'))
    for f in ('run.mjs','restore.mjs'):
        t=file(f).replace('../../../../src/runtime/',root).replace("from './broker.mjs'","from '../broker.mjs'")
        t=t.replace(",import.meta.url)",",new URL('../',import.meta.url))")
        if f=='restore.mjs':t=t.replace("new URL('traces/',new URL('../',import.meta.url))","new URL('traces/',import.meta.url)")
        t=edit(t,'const priorTable=' if f=='run.mjs' else 'const dir=',"data.arms="+MODES+";\n"+('const priorTable=' if f=='run.mjs' else 'const dir='))
        put(f,t)
    print('Checked generated channel ablations against registered host.')

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise RuntimeError('invalid arguments')
    main(bool(sys.argv[1:]))

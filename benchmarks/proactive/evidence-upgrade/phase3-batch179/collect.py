"""Single-use native collection, one independent prefix per source and panel."""
from corpus179 import ROOT,HERE,materialize,read
import sys,subprocess
from concurrent.futures import ThreadPoolExecutor

def run(i):
    with (HERE/'traces'/f'{i}.log').open('x') as log:
        for script,params in [('prefix',[HERE/'traces',str(i)]),('run',[str(i)]),('audit',[str(i),'--record']),('run',[str(i),'compare']),('run',[str(i),'future'])]:
            subprocess.run(['node','--import','tsx',HERE/(script+'.mjs'),*params],cwd=ROOT,stdout=log,check=True)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:]!=['--record']:raise SystemExit('single-use, --record required')
    assert read(HERE/'inputs.json')==materialize()
    for name in ('traces','native','audits','future'):(HERE/name).mkdir()
    with ThreadPoolExecutor(3) as workers:
        for j,_ in enumerate(workers.map(run,range(len(read(HERE/'inputs.json')['eligible'])))):print('Closed stream',j,flush=True)

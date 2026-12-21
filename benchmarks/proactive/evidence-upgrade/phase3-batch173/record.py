import gzip,sys,subprocess
from pathlib import Path

HERE=Path(__file__).resolve().parent
SOURCE=HERE.parent/'phase3-batch172'
ROOT=HERE.parents[3]

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    raw=subprocess.check_output(['node','--import','tsx',HERE/'audit.mjs'],cwd=ROOT)
    assert len(raw.splitlines())==64
    out=HERE/'audit.jsonl.gz'
    if sys.argv[1:]==['--record']:
        with out.open('xb') as f:f.write(gzip.compress(raw,mtime=0))
    else:
        assert not sys.argv[1:]
        assert raw.splitlines()==gzip.decompress(out.read_bytes()).splitlines()
    print('Reconstructed 64 simultaneous menus, using factual histories only.')

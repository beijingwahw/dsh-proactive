from pathlib import Path
import gzip,sys,subprocess
HERE=Path(__file__).resolve().parent
SOURCE=HERE.parent/'phase3-batch175'
ROOT=HERE.parents[3]

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    raw=subprocess.check_output(['node','--import','tsx',HERE/'record.mjs'],cwd=ROOT)
    assert len(raw.splitlines())==36
    p=HERE/'coalitions.jsonl.gz'
    if sys.argv[1:]==['--record']:
        with p.open('xb') as f:f.write(gzip.compress(raw,mtime=0))
    else:
        assert not sys.argv[1:]
        assert gzip.decompress(p.read_bytes()).splitlines()==raw.splitlines()
    print('Reconstructed 36 support lattices from factual observations.')

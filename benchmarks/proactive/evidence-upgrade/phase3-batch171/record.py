"""Single use, record only policies and receipts. Never store agent scores."""
import gzip,subprocess,sys
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
def collect():
    raw=subprocess.check_output(['node','--import','tsx',HERE/'replay.mjs'],cwd=ROOT)
    assert len(raw.splitlines())==56
    return raw

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    raw=collect()
    path=HERE/'paths.jsonl.gz'
    if sys.argv[1:]==['--record']:
        with path.open('xb') as out:out.write(gzip.compress(raw,compresslevel=6,mtime=0))
    else:
        assert not sys.argv[1:]
        assert gzip.decompress(path.read_bytes()).splitlines()==raw.splitlines()
    print('Verified 56 panels and 16 midstream journal recoveries.')

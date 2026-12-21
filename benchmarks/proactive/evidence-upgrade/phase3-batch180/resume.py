"""Resume only incomplete, inactive source indexes. Use the original downloader,
same commit URLs and identical screening. Never overwrite a completed source."""
import sys,time
from corpus179 import HERE,spec,observations

if __name__=='__main__':
    if not __debug__ or not sys.argv[1:]:raise SystemExit('specify inactive source IDs')
    for raw in sys.argv[1:]:
        i=int(raw)
        assert 0<=i<len(spec()['sources'])
        if (HERE/f'source-{i}'/'snapshots.json').exists():continue
        for attempt in range(3):
            try:
                observations(i,spec()['sources'][i],True)
                break
            except (OSError,AssertionError) as exc:
                print(i,type(exc).__name__,str(exc)[:140],flush=True)
                if attempt==2:raise
                time.sleep(10)

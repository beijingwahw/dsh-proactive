from pathlib import Path
import runpy

if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    here=Path(__file__).resolve().parent
    runpy.run_path(str(here.parent/'phase3-batch101/verify-history.py'))['verify'](here,102)

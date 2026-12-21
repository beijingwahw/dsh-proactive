"""B143 compatibility entry. All modes use the same strict native scorer."""
from verify import config, score, load, HERE, check, summary

if __name__=='__main__':
    import runpy
    runpy.run_path(str(HERE/'risk-score.py'),run_name='__main__')

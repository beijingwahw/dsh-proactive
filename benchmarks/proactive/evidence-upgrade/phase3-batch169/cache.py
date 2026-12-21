"""Optional, resumable raw-file fetch via persistent HTTPS connections."""
from pathlib import Path
import runpy,http.client,time,threading,hashlib
from concurrent.futures import ThreadPoolExecutor
HERE=Path(__file__).resolve().parent
d=runpy.run_path(str(HERE/'archive_data.py'))
cache=HERE.parents[3]/'.verifier-tmp'/'b169-source'
cache.mkdir(exist_ok=True,parents=True)
sessions=threading.local()
def fetch(path):
    key=hashlib.sha256(('https://raw.githubusercontent.com/'+path).encode()).hexdigest()
    file=cache/key
    if file.exists():return file.read_text(encoding='utf8')
    for i in range(6):
        if not getattr(sessions,'client',None):
            sessions.client=http.client.HTTPSConnection('raw.githubusercontent.com',timeout=15)
        try:
            sessions.client.request('GET','/'+path,headers={'User-Agent':'dsh-research-replay'})
            r=sessions.client.getresponse()
            raw=r.read()
            if r.status==404:raise FileNotFoundError(path)
            if r.status!=200:raise OSError(r.status)
            text=raw.decode()
            if path.endswith('.yml') and 'status:' not in text:raise ValueError(path)
            with file.open('xb') as f:f.write(raw)
            return text
        except FileNotFoundError:raise
        except (OSError,http.client.HTTPException):
            sessions.client.close()
            sessions.client=None
            if i==5:raise
            time.sleep(2**i)
def run(pair):
    i,s=pair
    base=s['repo']+'/'
    try:fetch(base+s['ref']+'/history/LICENSE')
    except FileNotFoundError:fetch(base+s['ref']+'/LICENSE')
    valid=0
    for date,paths in d['days'](i,s):
        values=[d['parse'](fetch(base+p)) for p in paths]
        if None not in values:valid+=1
        if valid==104:break
    print(i,'cached',flush=True)
if __name__=='__main__':
    with ThreadPoolExecutor(9) as pool:list(pool.map(run,enumerate(d['spec']()['sources'])))

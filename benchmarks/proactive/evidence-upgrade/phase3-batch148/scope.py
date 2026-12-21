"""Check for shared monitoring targets separately from repository novelty.
Private to the scorer. No URLs, filenames or dates are given to the actor.
"""
from collections import defaultdict
from urllib.parse import urlsplit
import re,json
from math import fsum
from score import verify
from reference import HERE,read,load,check

def hosts(raw):
    values=re.findall(r'(?m)^url: (.+)$',raw)
    return {h.lower().rstrip('.') for url in values if (h:=urlsplit(url.strip()).hostname)}

def grade():
    data,spec,digest=load()
    training=json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes())
    prior=set()
    for t in training:
        folder=HERE.parent/('phase3-batch'+str(t['batch']))
        files=json.loads((folder/('source-'+str(t['index']))/'snapshots.json').read_bytes())
        meta=json.loads((folder/('meta-'+str(t['index'])+'.json')).read_bytes())
        for day,*pair in t['archive']:
            for site in meta['spec']['sites']:
                rev=max((stamp,h) for stamp,h in meta['index'][site] if stamp[:10]==day)[1]
                prior.update(hosts(files[rev+'/history/'+site+'.yml']))
    scores=read('scores')
    assert scores['inputs']==digest
    cross=defaultdict(set)
    groups={}
    for i in data['eligible']:
        name=str(i)
        files=read('source-'+name+'/snapshots')
        h=set()
        unknown=0
        for v in files.values():
            values=hosts(v)
            if not values:unknown+=1
            h.update(values)
        for host in h:cross[host].add(name)
        groups[name]=dict(withTraining=len(h&prior),hosts=len(h),unknown=unknown)
    clean=[]
    for i,s in groups.items():
        s['sharedWith']=sorted(set().union(*(ids for ids in cross.values() if i in ids))-{i})
        if not(s['unknown'] or s['withTraining'] or s['sharedWith']):clean.append(i)
    def summarize(names):
        def diff(a,b):
            return round(fsum(scores['sources'][i][a]['logicalNet']-scores['sources'][i][b]['logicalNet']
                               for i in names),8) if names else None
        return dict(n=len(names),trialVsFree=diff('trial','free'),trialVsKeep=diff('trial','keep'),
            trialVsExpire=diff('trial','expire'),freeVsFrozen=diff('free','frozen'),freeVsStatic=diff('free','static'))
    return dict(unit='exact host name overlap, not service independence',trainingHosts=len(prior),
        groups=groups,clean=clean,all=summarize(groups),sensitivity=summarize(clean))

if __name__=='__main__':
    result=grade()
    print(result)
    verify('scope',result)

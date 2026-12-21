"""Run the unchanged B97 independent scorer and ablations with the admitted corpus."""
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

here=Path(__file__).resolve().parent
prior=here.parent/'phase3-batch97'


def module(name):
    spec=importlib.util.spec_from_file_location('b97_'+name,prior/(name+'.py'))
    result=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def study(root):
    raw=(here/'inputs.json.gz').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==(here/'input.sha256').read_text().strip()
    corpus=json.loads(gzip.decompress(raw))
    admission=json.loads((here/'admission.json').read_bytes())
    assert corpus['streams']==admission['streams'] and admission['enough']
    score=module('grade')
    score.corpus=corpus
    results=score.study(root)
    diag=module('diagnose')
    diag.corpus=corpus
    diag.verified=score.verified
    diagnostic=diag.diagnose(root)
    for provider,comparison in results['comparison'].items():
        assert diagnostic[provider]['controls']['range']['net']==comparison['pricedLifetime']
        assert diagnostic[provider]['withMajorProbe']['range']['net']==comparison['probeLifetime']
        comparison['publicUpperBound']=admission['support'][provider]['optimisticNonoverlapUpperBound']
        n=len(results['interventions'][provider]['nonoverlapping'])
        assert n<=comparison['publicUpperBound']
    return results,diagnostic


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    root=Path(sys.argv[1]) if len(sys.argv)>1 else here
    results,diagnostics=study(root)
    print(json.dumps(dict(results=results,diagnostics=diagnostics),indent=2))

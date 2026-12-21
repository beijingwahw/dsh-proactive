"""Must fail on operational drift even if the file binding layer is bypassed."""
from grade_value import read,trace,evaluate,HERE,hashlib
from copy import deepcopy
import value_receipt as receipt

def main():
    data=read('inputs')
    cfg=read('protocol')
    inv=read('inventory')
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    lengths=[len(trace(k,'two')['audit']['proof']['steps']) for k in range(4)]
    k=lengths.index(max(lengths))
    native=trace(k,'two')
    # Get an authentic checkpoint from the independent evaluator, then
    # exercise receipt validation without relying on hash or anchor mismatch.
    captured=[]
    verify=receipt.verify
    def record(*args):
        captured.append(deepcopy(args))
        return verify(*args)
    try:
        receipt.verify=record
        evaluate(native,'two',k,data,cfg,digest,set(),inv)
    finally:
        receipt.verify=verify
    original,=captured
    def reject(fn):
        args=deepcopy(original)
        fn(args[0])
        try:verify(*args)
        except AssertionError:return
        raise AssertionError('accepted corrupted receipt')
    reject(lambda t:t['proof']['decision'].update(coin=(cfg['tapes'][k][64]+1)%2**48))
    reject(lambda t:t['proof']['decision'].update(probabilities=[None,None]))
    reject(lambda t:t['proof']['stop'].update(used=99))
    if max(lengths):
        reject(lambda t:t['operations']['records'][0]['attempts'][0].update(state='outcome-unknown'))
        reject(lambda t:t['operations']['records'][0]['identity'].update(tenantId='other'))
        reject(lambda t:t['proof']['steps'][0]['answer'].update(qualifies=None))
        reject(lambda t:t['proof']['steps'][0]['before']['next'].update(index=64))
        reject(lambda t:t['spec']['items'][0].update(role=-1))
        reject(lambda t:t['proof']['steps'][0]['before']['choices'][0].update(gain=9999))
        reject(lambda t:t['spec']['weights'][0].__setitem__(0,.5))
        reject(lambda t:t['opened'][0].update(bytes=0))
        reject(lambda t:t['operations']['records'][0]['attempts'][0].update(evidence='0'*64))
    print('Rejected altered choice law, stop and archive evidence. Checked panel',k,'reads',max(lengths))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()

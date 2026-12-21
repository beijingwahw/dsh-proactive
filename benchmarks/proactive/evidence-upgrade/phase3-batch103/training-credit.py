"""Mask each training purchase at its original decision and follow its own branch to study end."""
import subprocess
from interventions import base, development, event, here, receipts, record, slot


def evaluate(root,panel):
    originals = receipts(root,'active')
    data = base.read_corpus(here if panel == 'primary' else development)
    reports = {}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8') as actor:
        try:
            for provider,calendar in data['streams'].items():
                facts,history,events = [],[],[]
                windows = [w for w in calendar if w['candidates']]
                for i,w in enumerate(windows):
                    if w['at'] > base.split:
                        break
                    d = originals[provider,w['at']]
                    c = d['chosenModel']
                    if c != base.skip:
                        e = event(actor,data,provider,windows,i,originals,facts,history,until=calendar[-1]['at'])
                        for arm in e['paths'].values():
                            arm['evaluationNet'] = sum(r['gain'] for r in arm['trace'] if r['at'] > base.split)
                        e['evaluationContentGain'] = e['paths']['visible']['evaluationNet']-e['paths']['masked']['evaluationNet']
                        events.append(e)
                        facts.append(record(data,provider,w,c,d['id']))
                    history.append(slot(w,c,d['predictions'],d['id']))
                reports[provider] = events
        finally:
            actor.stdin.close()
        assert actor.wait(timeout=10) == 0
    return reports

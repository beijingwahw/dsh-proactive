"""Upper bound on nonoverlapping eligible major-change observations, computed without outcomes or predictions."""
import json
from pathlib import Path
import sys

WEEK=604800000


def support(rows, cutoff, end):
    earliest_major=None
    previous_major=None
    last_at=None
    used_major=None
    next_free=cutoff+1
    witness=[]
    changes=[]
    for row in rows:
        if set(row)!={'at','upstreamMajor','offered'}:
            raise ValueError('expected only public calendar fields')
        at,major,offered=row['at'],row['upstreamMajor'],row['offered']
        if any(type(v) is not int for v in (at,major,offered)) or min(major,offered)<0 or at>end or (last_at is not None and at!=last_at+WEEK):
            raise ValueError('invalid chronological calendar')
        last_at=at
        if not offered: continue
        if previous_major is not None and major<previous_major:
            raise ValueError('calendar requires monotone upstream major')
        if previous_major!=major:
            changes.append(dict(at=at,major=major))
        previous_major=major
        if earliest_major is None: earliest_major=major
        # Each purchased major consumes this opportunity for all subsequent rows of that major.
        # Taking the earliest admissible week leaves maximum room for later, larger majors.
        if major>earliest_major and major!=used_major and next_free<=at<=end-12*WEEK:
            witness.append(dict(at=at,major=major))
            used_major=major
            next_free=at+12*WEEK+1
    return dict(visibleEpochs=changes,optimisticNonoverlapUpperBound=len(witness),witness=witness,
                meetsNecessarySupport=len(witness)>=3)


if __name__=='__main__':
    data=json.loads(Path(sys.argv[1]).read_bytes())
    if set(data)!={'cutoff','end','streams'}: raise ValueError('invalid public schedule')
    print(json.dumps({p:support(rows,data['cutoff'],data['end']) for p,rows in data['streams'].items()},indent=2))

from collections import Counter, defaultdict
from pathlib import Path
import csv
import hashlib
import json

root = Path('C:/Users/28646/AppData/Local/Temp/omni-life-pinned/omni-life-ef2469816cf7f242364a09ece2d3d4be70d07ca5')
results = root / 'results'

def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()

def table(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))

def jsonl(path):
    rows = [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]
    return rows

summary = table(results / 'summary.csv')
ablations = table(results / 'ablations.csv')
summary_by_model = {row['model']: row for row in summary}
ablation_by_key = {(row['model'], row['condition']): row for row in ablations}
model_dirs = sorted(p.parent for p in results.glob('*/qa.jsonl'))
assert len(model_dirs) == 11
assert len(summary) == 11 and len(summary_by_model) == 11
assert len(ablations) == 18 and len(ablation_by_key) == 18

checks = []
main_counts = []
ablation_counts = []
for directory in model_dirs:
    model = directory.name
    qa = jsonl(directory / 'qa.jsonl')
    assert len(qa) == 800
    assert len({row['qa_id'] for row in qa}) == 800
    assert Counter(row['track'] for row in qa) == {'content': 400, 'timing': 400}
    by_case = defaultdict(dict)
    for row in qa:
        assert type(row['correct']) is bool
        by_case[row['case_id']][row['track']] = row['correct']
    assert len(by_case) == 400
    assert all(set(value) == {'content', 'timing'} for value in by_case.values())
    content_correct = sum(row['correct'] for row in qa if row['track'] == 'content')
    timing_correct = sum(row['correct'] for row in qa if row['track'] == 'timing')
    joint_correct = sum(value['content'] and value['timing'] for value in by_case.values())

    streaming = jsonl(directory / 'streaming.jsonl')
    assert len(streaming) == 400
    assert len({row['case_id'] for row in streaming}) == 400
    assert {row['case_id'] for row in streaming} == set(by_case)
    assert all(type(row['full_correct']) is bool for row in streaming)
    assert all(isinstance(row['score_source'], str) and row['score_source'] for row in streaming)
    outcomes = Counter(row['full_correct'] for row in streaming)
    original = sum(row['score_source'] == 'original' for row in streaming)
    expected = summary_by_model[model]
    observed = {
        'content_correct': content_correct,
        'timing_correct': timing_correct,
        'joint_correct': joint_correct,
        'scenes': 400,
        'correct': outcomes[True],
        'incorrect': outcomes[False],
        'pending': 0,
        'full_correct_percent': round(outcomes[True] * 100 / 400, 2),
        'original_protocol': original,
        'supplemental': 400 - original,
    }
    expected_numeric = {key: (float(value) if key == 'full_correct_percent' else int(value)) for key, value in expected.items() if key != 'model'}
    assert observed == expected_numeric, (model, observed, expected)
    main_counts.append({'model': model, **observed})

    ablation_path = directory / 'ablations.jsonl'
    if ablation_path.is_file():
        rows = jsonl(ablation_path)
        assert len({(row['condition'], row['case_id']) for row in rows}) == len(rows)
        arms = defaultdict(list)
        for row in rows:
            arms[row['condition']].append(row)
        for condition, arm_rows in arms.items():
            assert len(arm_rows) == 400
            assert len({row['case_id'] for row in arm_rows}) == 400
            assert all(type(row['full_correct']) is bool for row in arm_rows)
            arm_outcomes = Counter(row['full_correct'] for row in arm_rows)
            arm_original = sum(row['score_source'] == 'original' for row in arm_rows)
            arm_observed = {
                'scenes': 400,
                'correct': arm_outcomes[True],
                'incorrect': arm_outcomes[False],
                'pending': 0,
                'full_correct_percent': round(arm_outcomes[True] * 100 / 400, 2),
                'original_protocol': arm_original,
                'supplemental': 400 - arm_original,
            }
            arm_expected = ablation_by_key[(model, condition)]
            arm_expected_numeric = {key: (float(value) if key == 'full_correct_percent' else int(value)) for key, value in arm_expected.items() if key not in {'model', 'condition'}}
            assert arm_observed == arm_expected_numeric, (model, condition, arm_observed, arm_expected)
            ablation_counts.append({'model': model, 'condition': condition, **arm_observed})

assert len(ablation_counts) == 18
judge_panel = table(results / 'judge-panel.csv')
assert len(judge_panel) == 1600
result_files = sorted(path for path in results.rglob('*') if path.is_file())
report = {
    'schemaVersion': '1.0.0-external-aggregate-result-recomputation',
    'objective': '世界上最好的主动智能',
    'status': 'RELEASED_AGGREGATE_TABLES_RECOMPUTED_NO_OFFICIAL_SCORER_OR_MODEL_INFERENCE',
    'evidenceClass': 'PINNED_RELEASED_RESULT_RECORD_RECOMPUTATION_NOT_OFFICIAL_DATASET_OR_AUTHOR_BASELINE_REPRODUCTION',
    'identity': {
        'repositoryUrl': 'https://github.com/todayai-labs/omni-life',
        'repositoryCommit': 'ef2469816cf7f242364a09ece2d3d4be70d07ca5',
        'sourceArchiveSha256': '5d08e654bfb2c431b0a79cc9c21208f3ec4e85b1f31746acf08afda144a51028',
        'publishedDatasetRevision': '5f776e25cb1f1eb51b42bc2ddf82eab795544755',
        'latestDatasetRevision': '5deda5205700b978f2c00fcc0475988379cb8cdc',
    },
    'environment': {
        'python': '3.13.3',
        'dependenciesInstalled': False,
        'credentialsInspected': False,
        'networkUsedForDataset': False,
    },
    'recomputed': {
        'models': len(main_counts),
        'qaAnswers': len(main_counts) * 800,
        'streamingScenes': len(main_counts) * 400,
        'ablationConditions': len(ablation_counts),
        'ablationScenes': len(ablation_counts) * 400,
        'judgePanelRows': len(judge_panel),
        'main': main_counts,
        'ablations': ablation_counts,
    },
    'sourceHashes': {
        'summary.csv': sha256(results / 'summary.csv'),
        'ablations.csv': sha256(results / 'ablations.csv'),
        'judge-panel.csv': sha256(results / 'judge-panel.csv'),
        'experiment-versions.json': sha256(results / 'experiment-versions.json'),
        'resultFileCount': len(result_files),
        'resultTreeSha256': hashlib.sha256(''.join(f'{path.relative_to(results).as_posix()}:{sha256(path)}\n' for path in result_files).encode()).hexdigest(),
    },
    'blockers': [
        'The official dataset files and streaming protocol were not obtained because Hugging Face connections failed.',
        'The official evaluation reproduce/check command was not executed.',
        'Stored verdicts and released model outputs were recomputed only at the aggregate-table level; semantic adjudication and model inference were not reproduced.',
        'Dataset/media/results license terms remain unverified.',
        'The separately supplied OMNI_LIFE_HANDOFF prepared-input cache remains unavailable.',
        'No matched comparison against the local proactive system exists and no superiority is established.',
    ],
    'guards': {
        'pinnedSourceArchiveVerified': True,
        'releasedAggregateTablesIndependentlyRecomputed': True,
        'officialDatasetFullyVerified': False,
        'officialScorerExecuted': False,
        'externalModelInferenceExecuted': False,
        'authorBaselineFullyReproduced': False,
        'matchedComparisonExecuted': False,
        'localSuperiorityEstablished': False,
        'worldBestEstablished': False,
    },
    'completionStatus': 'NOT_ACHIEVED',
}
out = Path('C:/Users/28646/AppData/Local/Temp/omni-life-aggregate-recomputation.json')
out.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'status': report['status'], 'models': len(main_counts), 'qaAnswers': 8800, 'streamingScenes': 4400, 'ablationConditions': len(ablation_counts), 'ablationScenes': 7200, 'judgePanelRows': 1600, 'reportSha256': sha256(out)}, indent=2))

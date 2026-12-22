// Only priors that the next calendar can actually install compete here.
// The archive comparison may also contain no-read and static controls.
const priors = ['transfer', 'reset', 'frozen', 'shuffled'] as const;
type Prior = typeof priors[number];
type Table<T> = Readonly<Record<Prior, T> & Partial<Record<'noRead' | 'static', T>>>;
type Matrix = Table<Table<number>>;
type Query = { taskId: string; scope: 'root' | 'secondary'; answers: readonly [Matrix, Matrix] };
type Input = { comparison: { maximum: Matrix; queries: readonly Query[] }; reads: number };
type Decision = { choice: Prior; worstTicks: number; tied: Prior[] };
type Candidate = Pick<Query, 'taskId' | 'scope'> & { answers: [Decision, Decision]; benefitTicks: number };
type Selection = {
  before: Decision; selected: Candidate | null; candidateCount: number;
  reason: 'quota-exhausted' | 'no-positive-value' | 'buy';
};

// The largest possible difference is 21 goals and ten inspection fees.
const feeTicks = 8;
const maxDifference = 21 * 210 + 10 * feeTicks;

function decide(matrix: Matrix): Decision {
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix) || priors.some(p =>
    !Object.hasOwn(matrix, p) || !matrix[p] || typeof matrix[p] !== 'object' || Array.isArray(matrix[p])))
    throw Error('invalid-history-prior-matrix');
  const losses = priors.map(p => {
    let worst = 0;
    for (const q of priors) {
      const advantage = matrix[p][q];
      if (!Object.hasOwn(matrix[p], q) || !Number.isSafeInteger(advantage) || Math.abs(advantage) > maxDifference
        || (p === q && advantage !== 0) || advantage + matrix[q][p] < 0)
        throw Error('invalid-history-prior-advantage');
      worst = Math.max(worst, advantage);
    }
    return worst;
  });
  const worstTicks = Math.min(...losses);
  const tied = priors.filter((_, i) => losses[i] === worstTicks);
  return { choice: tied[0], worstTicks, tied };
}

/** Plan at most one historical read without seeing its answer or any later calendar. */
export function selectHistoryPrior(input: Input): Selection {
  if (!input?.comparison || !Number.isSafeInteger(input.reads) || input.reads < 0 || input.reads > 10
    || !Array.isArray(input.comparison.queries) || input.comparison.queries.length > 42)
    throw Error('invalid-history-prior-input');
  const { maximum, queries } = input.comparison;
  const before = decide(maximum);
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const query of queries) {
    if (!query || typeof query.taskId !== 'string' || !/^window-(1[1-9]|2[0-9]|3[01])$/.test(query.taskId)
      || (query.scope !== 'root' && query.scope !== 'secondary')
      || !Array.isArray(query.answers) || query.answers.length !== 2)
      throw Error('invalid-history-prior-query');
    const { taskId, scope, answers: [zero, one] } = query;
    const key = taskId + '/' + scope;
    if (seen.has(key)) throw Error('duplicate-history-prior-query');
    seen.add(key);
    const answers: [Decision, Decision] = [decide(zero), decide(one)];
    for (const p of priors) for (const q of priors)
      if (Math.max(zero[p][q], one[p][q]) !== maximum[p][q])
        throw Error('invalid-history-prior-partition');
    const benefitTicks = before.worstTicks - Math.max(answers[0].worstTicks, answers[1].worstTicks) - feeTicks;
    candidates.push({ taskId, scope, answers, benefitTicks });
  }
  candidates.sort((a, b) => b.benefitTicks - a.benefitTicks
    || Number(a.taskId.slice(7)) - Number(b.taskId.slice(7))
    || Number(a.scope === 'secondary') - Number(b.scope === 'secondary'));
  const selected = input.reads < 10 && candidates[0]?.benefitTicks > 0 ? candidates[0] : null;
  return { before, selected, candidateCount: queries.length,
    reason: input.reads === 10 ? 'quota-exhausted' : selected ? 'buy' : 'no-positive-value' };
}

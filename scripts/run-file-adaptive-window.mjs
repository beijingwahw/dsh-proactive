// Explicit offline replay. Each revision is released only after the controller
// persists the decision that must be made without seeing it.
import { fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { TaskResourceMeter } from '../src/runtime/task-resource-meter.ts';
import { adaptiveProgramDigest, adaptiveReleasePanel, firstVetoAnalysisDigest } from './lib/adaptive-release-panel.mjs';

let calendar = { args: process.argv.slice(2) };
while (calendar) calendar = await runCalendar(calendar.args, calendar.session);

async function runCalendar(args, session) {
  const [panelId, destination, ...flags] = args;
  const downstream = flags.includes('--downstream-query');
  const explicitDirected = flags.includes('--directed-query');
  const directed = downstream || explicitDirected;
  const explicitTrial = flags.includes('--paired-query-trial');
  const explicitRelease = flags.includes('--signal-release-trial');
  const explicitVeto = flags.includes('--first-veto');
  const shadowVeto = flags.includes('--shadow-veto');
  const throughRegistry = flags.includes('--through-registry');
  const firstVeto = explicitVeto || shadowVeto;
  const registryPath = flags.find(flag => flag.startsWith('--shadow-registry='));
  const registryPin = flags.find(flag => flag.startsWith('--registry-sha256='));
  const explicitForecast = flags.includes('--forecast-release');
  const priced = explicitForecast || firstVeto;
  const releaseTrial = explicitRelease || priced;
  const declareOnly = flags.includes('--declare-only');
  const collectDeclared = flags.includes('--collect-declared');
  const pin = flags.find(flag => flag.startsWith('--panel-sha256='));
  const pairedTrial = directed || explicitTrial || releaseTrial;
  const explicitGuard = flags.includes('--guarded-query');
  const guarded = explicitGuard || releaseTrial;
  const explicitRenewal = flags.includes('--renewing-channel');
  const renewing = directed || guarded || explicitRenewal || releaseTrial;
  if (!destination || destination.startsWith('--') || declareOnly && collectDeclared
    || (declareOnly || collectDeclared) && !releaseTrial || collectDeclared !== Boolean(pin)
    || pin && !/^--panel-sha256=[a-f0-9]{64}$/.test(pin)
    || shadowVeto && (!declareOnly && !collectDeclared || directed || explicitVeto)
    || throughRegistry && !(shadowVeto && collectDeclared)
    || (shadowVeto && collectDeclared) !== Boolean(registryPath)
    || (shadowVeto && collectDeclared) !== Boolean(registryPin)
    || registryPath && !registryPath.slice('--shadow-registry='.length).trim()
    || registryPin && !/^--registry-sha256=[a-f0-9]{64}$/.test(registryPin)
    || flags.length !== [explicitTrial, explicitRenewal, explicitGuard, explicitDirected, downstream, explicitRelease, explicitForecast, explicitVeto,
      shadowVeto, throughRegistry, registryPin, registryPath, declareOnly, collectDeclared, pin].filter(Boolean).length) {
    throw Error('expected <panel-id> <destination> [--paired-query-trial] [--renewing-channel] [--guarded-query] [--directed-query] [--downstream-query] [--signal-release-trial | --forecast-release | --first-veto | --shadow-veto] [--declare-only | --collect-declared --panel-sha256=<digest> [--shadow-registry=<path> --registry-sha256=<digest> [--through-registry]]]');
  }
  const { tasks, scopes, tenantId: historicalTenant, binding } = adaptiveReleasePanel(panelId);
  const staggered = binding.study === 'staggered-release-replay.v2';
  if ((pairedTrial || renewing) && !staggered) throw Error('signal experiments require a staggered v2 panel');
  const output = resolve(destination);
  // All matched branches share task identities. Every newly registered v2
  // collection has its own tenant even if it reuses a historical calendar.
  const runId = !priced ? undefined : collectDeclared
    ? JSON.parse(readFileSync(join(output, 'panel.json'))).runId : randomBytes(16).toString('hex');
  if (priced && (typeof runId !== 'string' || !/^[a-f0-9]{32}$/.test(runId))) throw Error('invalid release run id');
  const tenantId = priced ? 'release-replay-' + createHash('sha256').update(JSON.stringify([binding, runId])).digest('hex')
    : historicalTenant;
  if (!collectDeclared) mkdirSync(output);
  const save = (file, data) => writeFileSync(file, JSON.stringify(data), { flag: 'wx', flush: true });
  const signalTrial = 'paired-query.v1', sourceId = 'paired-query-tape.v1';
  const signalPersistence = 'renewing-channel.v1';
  const signalGuard = 'guarded-query.v1';
  const ageGuard = 'age-guarded-query.v1', signalRelease = 'paired-signal-release.v1';
  const forecastRelease = 'paired-signal-release.v2';
  const signalAllocation = 'directed-query.v1';
  const downstreamAllocation = 'downstream-query.v1';
  const study = { ...binding, ...(staggered ? { earlyRelease: 'purchased-only.v1' } : {}),
    ...(renewing ? { signalPersistence } : {}), ...(guarded ? { signalGuard } : {}),
    ...(releaseTrial ? { ageGuard, signalRelease } : {}),
    ...(priced ? { forecastRelease, runId } : {}),
    ...(firstVeto ? { firstVeto: 'first-veto.v1', analysis: firstVetoAnalysisDigest() } : {}),
    ...(shadowVeto ? { shadowVeto: 'first-veto-shadow.v1' } : {}),
    ...(directed ? { signalAllocation } : {}), ...(downstream ? { downstreamAllocation } : {}) };
  // Commit every evaluation draw before starting any actor, including draws
  // for tasks where the trial will ultimately have no query opportunity.
  function commitTrialTape() {
    const ids = tasks.filter(({ task }) => task.phase === 'eval').map(({ task }) => task.id);
    const file = join(output, 'trial-tape.json');
    const metadata = { version: sourceId, panel: binding.panel, program: binding.program, tenantId };
    if (collectDeclared && !equal(readdirSync(output).sort(), ['panel.json', 'trial-tape.json']))
      throw Error('collection requires a fresh declaration without any results');
    const bytes = collectDeclared ? readFileSync(file) : Buffer.from(JSON.stringify({
      ...metadata, draws: Object.fromEntries(ids.map(id => [id, randomBytes(6).readUIntBE(0, 6)])),
    }));
    const tape = JSON.parse(bytes), { draws } = tape;
    if (!equal(tape, { ...metadata, draws }) || !equal(Object.keys(draws), ids)
      || Object.values(draws).some(n => !Number.isSafeInteger(n) || n < 0 || n >= 2 ** 48))
      throw Error('invalid declared release tape');
    const trialTapeDigest = createHash('sha256').update(bytes).digest('hex');
    const declaration = { ...study, signalTrial, trialTapeDigest };
    const panelFile = join(output, 'panel.json');
    if (collectDeclared) {
      const recorded = readFileSync(panelFile);
      if (createHash('sha256').update(recorded).digest('hex') !== pin.split('=')[1]
        || !equal(JSON.parse(recorded), declaration)) throw Error('release declaration does not match external pin or current program');
      return draws;
    }
    writeFileSync(file, bytes, { flag: 'wx', flush: true });
    save(panelFile, declaration);
    // Expose a receipt to an independent caller before any outcomes exist.
    // Keeping this digest in the archive alone would not detect replacement.
    const panelDigest = createHash('sha256').update(JSON.stringify(declaration)).digest('hex');
    process.stderr.write(JSON.stringify({ event: 'paired-query-declared', panel: binding.panel, panelDigest }) + '\n');
    return draws;
  }
  const trialDraws = pairedTrial ? commitTrialTape() : null;
  const stamp = () => ({ ...process.cpuUsage(), wall: performance.now() });
  async function restoreShadow() {
    const start = stamp();
    const { recoverShadowPrefix } = await import('./score-file-signal-release.mjs');
    const { createFirstVetoAdvisor } = await import('../src/runtime/file-first-veto-advisor.ts');
    const { totalRuns, index, registryDigest, prefixHead, snapshot, feedback, advance, feasibility } = recoverShadowPrefix(
      registryPath.slice('--shadow-registry='.length), registryPin.split('=')[1], output, pin.split('=')[1]);
    const advisor = createFirstVetoAdvisor(totalRuns);
    for (const [i, row] of feedback.entries()) advisor.observe(i, row);
    const actual = advisor.snapshot();
    if (!equal(actual, snapshot) || actual.cursor !== index) throw Error('inconsistent recovered shadow state');
    process.stderr.write(JSON.stringify({ event: 'shadow-prefix-recovered', registryDigest, index, feasibility }) + '\n');
    return { advisor, advance, totalRuns, registryDigest, index, prefixHead, start };
  }
  function prepareAdvice({ advisor, totalRuns, registryDigest, index, prefixHead, start }) {
    const state = advisor.checkpoint();
    if (state.cursor !== index || state.totalRuns !== totalRuns) throw Error('incorrect shadow session cursor');
    const base = { version: study.shadowVeto, registryDigest, totalRuns, index, prefixHead,
      state, restore: { start, end: stamp() } };
    // Never give the advisor the tape, file contents, task identity or
    // resulting action. The advice has no path back to the worker.
    return prior => {
      if (!prior) return { ...base, priorId: null, input: null, plans: null };
      const p = prior.context, f = p.adaptiveWindow.releaseForecast;
      const input = { source: f.source, slots: p.informationAllowance.remaining, remaining: p.remainingTasks,
        preferred: p.actionDistribution.preferred,
        forecasts: { immediate: f.immediate.net, delayed: f.delayed.net, skip: f.skip.net } };
      return { ...base, priorId: prior.id, input, plans: advisor.propose(input) };
    };
  }
  if (shadowVeto && collectDeclared && !session) session = await restoreShadow();
  const advise = session ? prepareAdvice(session) : undefined;
  if (!pairedTrial) {
    save(join(output, 'panel.json'), study);
    if (renewing) {
      const panelDigest = createHash('sha256').update(JSON.stringify(study)).digest('hex');
      process.stderr.write(JSON.stringify({ event: 'renewing-channel-declared', panel: binding.panel, panelDigest }) + '\n');
    }
  }
  const workerUrl = new URL('./lib/native-file-history-actor.mjs', import.meta.url);
  let vetoLock;
  function lockVeto(target, prior) {
    if (vetoLock) throw Error('first veto already recorded');
    if (advise && (target?.priorId !== prior?.id || (!!target !== !!prior))) throw Error('missing shadow prior');
    const suggestion = advise ? { shadow: advise(prior) } : {};
    vetoLock = { version: study.firstVeto, runId, target, ...suggestion, hostCpu: process.cpuUsage(), wall: performance.now() };
    save(join(output, 'first-veto.json'), vetoLock);
  }

  async function collect(mode, information, variant) {
    if (adaptiveProgramDigest() !== binding.program) throw Error('actor sources changed between branches');
    const downstreamTrial = variant === 'downstream-trial';
    const allocate = downstreamTrial || variant === 'directed-trial';
    const age = variant === 'age' || variant === 'age-trial';
    const forecast = variant === 'priced-trial';
    const timingTrial = variant === 'age-trial' || variant === 'guarded-trial' || forecast;
    const trial = allocate || variant === 'trial' || variant === 'renewing-trial' || timingTrial;
    const signalBarrier = priced && trial;
    if (firstVeto && trial && !forecast && !vetoLock) throw Error('missing prior veto declaration');
    const guard = variant === 'guarded' || variant === 'guarded-trial' || forecast;
    const renew = allocate || guard || age || variant === 'renewing' || variant === 'renewing-trial';
    if (variant !== undefined && (!staggered || mode !== 'full' || information !== 'value'
      || downstreamTrial && !downstream || allocate && !directed || guard && !guarded || renew && !renewing
      || trial && !pairedTrial || (age || timingTrial) && !releaseTrial || forecast && !priced
      || !trial && !renew && !['fixed', 'passive'].includes(variant))) throw Error('invalid signal variant');
    const name = mode + '-' + information + (variant ? '-' + variant : '');
    const root = join(output, name);
    const workspace = join(root, 'actor');
    const input = join(workspace, 'input');
    mkdirSync(root);
    mkdirSync(workspace);
    mkdirSync(input);
    const release = (files, selected = scopes) => {
      for (const s of selected) writeFileSync(join(input, s + '.txt'), Buffer.from(files[s], 'base64'));
    };
    const inventory = () => scopes.map(s => createHash('sha256')
      .update(readFileSync(join(input, s + '.txt'))).digest('hex'));
    release(tasks[0].baseline);
    const config = { tenantId, scopes, seed: 1, mode, objective: 'change', forecast: 'task-window',
      information, trainingInformation: 'none', informationBudget: binding.informationBudget,
      byteChangeModel: 'joint-pair.v1',
      acquisitionRule: staggered ? 'adaptive-window-budget.v2' : 'adaptive-window-budget.v1',
      ...(renew ? { signalPersistence } : {}),
      ...(guard ? { signalGuard } : {}),
      ...(age ? { signalGuard: ageGuard } : {}),
      ...(allocate ? { signalAllocation: downstreamTrial ? downstreamAllocation : signalAllocation } : {}),
      ...(trial ? { signalTrial: forecast ? forecastRelease : timingTrial ? signalRelease : signalTrial,
        informationEntropy: { method: 'host-uniform-48.v1', sourceId } }
        : variant && !renew ? { signalLearning: variant } : {}),
      actionSampling: 'epsilon-uniform-48.v1' };
    const worker = fork(workerUrl, ['--adaptive-window-source'], { cwd: workspace,
      execArgv: ['--import', import.meta.resolve('tsx')], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const exit = new Promise(resolve => { worker.once('exit', resolve); worker.once('error', resolve); });
    let actorCpu, closing = false;
    const clock = {
      wall: () => performance.now(),
      cpu() {
        const host = process.cpuUsage();
        return { user: host.user + actorCpu.user, system: host.system + actorCpu.system };
      },
    };
    const send = message => new Promise((resolve, reject) => {
      const guardedPlan = signalBarrier && message.stage === 'plan' && message.task.phase === 'eval';
      let published;
      const clean = () => { worker.off('exit', stop); worker.off('message', receive); worker.off('error', fail); };
      const fail = error => { clean(); reject(error); };
      const stop = code => fail(Error('actor exited during ' + message.stage + ' with code ' + code));
      const receive = row => {
        if (row.stage === 'signal-prior') {
          try {
            if (!guardedPlan || published || row.taskId !== message.task.id || !row.prior || !row.actorCpu)
              throw Error('unexpected signal declaration');
            const i = tasks.findIndex(t => t.task.id === row.taskId) - binding.train;
            const p = row.prior.context, window = p.adaptiveWindow;
            const needed = i >= 0 && i % 2 === 0 && p.remainingTasks > 1 && p.informationAllowance.remaining > 0
              && (!timingTrial || window.guard.buy === true)
              && (!forecast || window.releaseForecast?.allow === true);
            if (row.needed !== needed || p.signalTrial !== config.signalTrial || p.remainingTasks !== message.task.remainingTasks)
              throw Error('inconsistent declaration before assignment');
            published = { version: 'signal-prior.v1', taskId: row.taskId, prior: row.prior, needed,
              actorCpu: row.actorCpu, hostCpu: process.cpuUsage(), wall: clock.wall() };
            save(join(root, row.taskId + '-declaration.json'), published);
            // Reserve the first negative decision before the reference arm
            // (or any other paired program) can receive the shared draw.
            if (firstVeto && forecast && !vetoLock && window.releaseForecast?.allow === false) {
              if (needed) throw Error('veto must not consume a draw');
              lockVeto({ taskId: row.taskId, evalIndex: i, priorId: row.prior.id,
                source: window.releaseForecast.source, paidNet: window.releaseForecast.paidNet }, row.prior);
            }
            worker.send({ stage: 'signal-grant', taskId: row.taskId, ...(needed ? { pair: trialDraws[row.taskId] } : {}) });
          } catch (error) { fail(error); }
          return;
        }
        clean();
        if (row.error) return reject(Error(row.error));
        if (guardedPlan && (!published || !equal(published.prior, row.prior)))
          return reject(Error('signal prior changed after assignment'));
        if (row.actorCpu) actorCpu = row.actorCpu;
        resolve(row);
      };
      worker.once('exit', stop); worker.once('error', fail); worker.on('message', receive);
      worker.send(message);
    });
    try {
      const opened = await send({ stage: 'open', config, signalBarrier });
      if (opened.opened !== true || !opened.actorCpu) throw Error('missing actor CPU baseline');
      // Record both processes before the first metered task. A combined counter
      // alone cannot distinguish process startup from the first decision.
      save(join(root, 'open.json'), {
        version: 'adaptive-resource-open.v1', branch: name, tenantId, program: binding.program,
        actorCpu: opened.actorCpu, hostCpu: process.cpuUsage(), wall: clock.wall(),
      });
      for (const [index, { task, draw, earlyFiles, files }] of tasks.entries()) {
        const meter = new TaskResourceMeter(binding.taskBudget, clock);
        const phase = (name, message) => {
          if (!meter.withinBudget()) throw Error('resource budget exhausted before ' + name);
          return meter.phase(name, () => send({ stage: name, ...message }));
        };
        try {
          const entropy = { prior: draw.prior };
          if (trial && !signalBarrier && task.phase === 'eval') entropy.pair = trialDraws[task.id];
          const first = await phase('plan', { task, entropy });
          save(join(root, task.id + '-prior.json'), first);
          const key = first.query.chosenModel;
          if (key !== 'none' && !scopes.some(s => key === 'inspect:' + s)) throw Error('invalid release selection');
          const acquired = key === 'none' ? null : key.slice(8);
          // Unpurchased inputs retain the previous final inventory. Do not
          // stage either new revision until the external query receipt exists.
          if (staggered) release(earlyFiles, acquired === null ? [] : [acquired]);
          else release(files);
          const visibility = staggered ? { earlyRelease: { version: study.earlyRelease, acquired,
            beforePrepare: inventory() } } : {};
          const prepared = await phase('prepare', { acquired, actionDraw: draw.action });
          save(join(root, task.id + '-action.json'), { ...prepared, ...visibility });
          if (staggered) release(files);
          const settled = await phase('execute', { chosen: prepared.action.chosenModel, dispatch: 'execute',
            ...(staggered ? { executeAt: task.windowEnd + 500 } : {}),
            entry: index % 2 ? 'prospective' : 'ordinary', restart: false });
          save(join(root, task.id + '-outcome.json'), settled);
        } finally {
          save(join(root, task.id + '-meter.json'), meter.finish());
        }
        if (!meter.withinBudget()) throw Error('over-budget task retained at ' + task.id);
      }
      const resources = await send({ stage: 'close' });
      // The actor closes its own IPC channel in the reply's send callback.
      closing = true;
      if (adaptiveProgramDigest() !== binding.program) throw Error('actor sources changed during replay');
      save(join(root, 'resources.json'), resources);
      const state = JSON.parse(readFileSync(join(workspace, 'state.json')));
      const bytes = gzipSync(JSON.stringify(exportFileTrajectory(state)));
      writeFileSync(join(output, name + '.json.gz'), bytes, { flag: 'wx', flush: true });
    } finally {
      if (!closing && worker.connected && worker.exitCode === null) worker.disconnect();
      await exit;
    }
  }

  if (!declareOnly) {
    if (shadowVeto) {
      await collect('full', 'value', 'priced-trial');
      if (!vetoLock) lockVeto(null);
    }
    for (const mode of ['full', 'frozen', 'reset', 'shuffled', 'static']) {
      for (const information of ['none', 'value']) await collect(mode, information);
    }
  }
  if (staggered && !declareOnly) {
    for (const signalLearning of ['fixed', 'passive']) await collect('full', 'value', signalLearning);
    if (renewing) await collect('full', 'value', 'renewing');
    if (guarded) await collect('full', 'value', 'guarded');
    if (firstVeto) {
      if (!shadowVeto) {
        await collect('full', 'value', 'priced-trial');
        if (!vetoLock) lockVeto(null);
      }
      await collect('full', 'value', 'guarded-trial');
    }
    if (pairedTrial) await collect('full', 'value', 'trial');
    if (pairedTrial && renewing) await collect('full', 'value', 'renewing-trial');
    if (directed) await collect('full', 'value', 'directed-trial');
    if (downstream) await collect('full', 'value', 'downstream-trial');
    if (releaseTrial) {
      if (!firstVeto) await collect('full', 'value', 'guarded-trial');
      await collect('full', 'value', 'age');
      await collect('full', 'value', 'age-trial');
      if (priced && !firstVeto) await collect('full', 'value', 'priced-trial');
    }
    if (firstVeto && study.analysis !== firstVetoAnalysisDigest()) throw Error('first-veto analysis changed during collection');
  }
  if (throughRegistry) {
    // No on-disk cache is trusted. A new invocation audits its entire
    // completed prefix. In one invocation each new archive is admitted once.
    const start = stamp();
    const { index, prefixHead, next, feedback, checkpoint, finalSnapshot } = session.advance();
    session.advisor.observe(session.index, feedback);
    if (!equal(session.advisor.checkpoint(), checkpoint) || !next && !equal(session.advisor.snapshot(), finalSnapshot))
      throw Error('shadow state differs after feedback');
    if (next) return { args: [next.panel, next.root, '--shadow-veto', '--through-registry', '--collect-declared',
      '--panel-sha256=' + next.panelDigest, registryPath, registryPin],
      session: { ...session, index, prefixHead, start } };
    const end = stamp();
    process.stderr.write(JSON.stringify({ event: 'shadow-registry-collected', registryDigest: session.registryDigest,
      index, prefixHead, finalAdmission: { cpuMs: (end.user - start.user + end.system - start.system) / 1000,
        wallMs: end.wall - start.wall }, independentScoreRequired: true }) + '\n');
  }
}

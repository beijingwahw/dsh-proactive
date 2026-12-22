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
import { adaptiveProgramDigest, adaptiveReleasePanel, chronologicalBinding, chronologicalPanels,
  firstVetoAnalysisDigest } from './lib/adaptive-release-panel.mjs';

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
  const routed = flags.includes('--route-veto');
  const adaptiveRoute = flags.includes('--adaptive-route');
  const single = adaptiveRoute || flags.includes('--single-route');
  const shadowVeto = routed || flags.includes('--shadow-veto');
  const registered = shadowVeto || single;
  const throughRegistry = flags.includes('--through-registry');
  const firstVeto = explicitVeto || shadowVeto;
  const pathFlag = single ? '--single-registry=' : '--shadow-registry=';
  const registryPath = flags.find(flag => flag.startsWith(pathFlag));
  const registryPin = flags.find(flag => flag.startsWith('--registry-sha256='));
  const explicitForecast = flags.includes('--forecast-release');
  const priced = explicitForecast || firstVeto || single;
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
    || registered && (!declareOnly && !collectDeclared || directed || explicitVeto)
    || adaptiveRoute && flags.includes('--single-route')
    || single && (shadowVeto || explicitTrial || explicitRenewal || explicitGuard || explicitForecast || explicitRelease)
    || throughRegistry && !(registered && collectDeclared)
    || (registered && collectDeclared) !== Boolean(registryPath)
    || (registered && collectDeclared) !== Boolean(registryPin)
    || registryPath && !registryPath.slice(pathFlag.length).trim()
    || registryPin && !/^--registry-sha256=[a-f0-9]{64}$/.test(registryPin)
    || flags.length !== [explicitTrial, explicitRenewal, explicitGuard, explicitDirected, downstream, explicitRelease, explicitForecast, explicitVeto,
      flags.includes('--route-veto'), flags.includes('--adaptive-route'), flags.includes('--shadow-veto'),
      flags.includes('--single-route'), throughRegistry,
      registryPin, registryPath, declareOnly, collectDeclared, pin].filter(Boolean).length) {
    throw Error('expected <panel-id> <destination> [--paired-query-trial] [--renewing-channel] [--guarded-query] [--directed-query] [--downstream-query] [--signal-release-trial | --forecast-release | --first-veto | --shadow-veto | --route-veto | --single-route | --adaptive-route] [--declare-only | --collect-declared --panel-sha256=<digest> [' + pathFlag + '<path> --registry-sha256=<digest> [--through-registry]]]');
  }
  const chronological = chronologicalPanels.includes(panelId);
  if (chronological && !adaptiveRoute) throw Error('chronological panels require --adaptive-route');
  const source = chronological ? { binding: chronologicalBinding(panelId) } : adaptiveReleasePanel(panelId);
  const { tenantId: historicalTenant, binding } = source;
  let { tasks, scopes } = source;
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
    ...(single ? { signalRelease, singleRoute: adaptiveRoute ? 'single-route.v2' : 'single-route.v1',
      analysis: firstVetoAnalysisDigest() }
      : releaseTrial ? { ageGuard, signalRelease } : {}),
    ...(priced ? { forecastRelease, runId } : {}),
    ...(firstVeto ? { firstVeto: 'first-veto.v1', analysis: firstVetoAnalysisDigest() } : {}),
    ...(shadowVeto ? { shadowVeto: 'first-veto-shadow.v1' } : {}),
    ...(routed ? { routeVeto: 'veto-route.v1' } : {}),
    ...(directed ? { signalAllocation } : {}), ...(downstream ? { downstreamAllocation } : {}) };
  // Commit every evaluation draw before starting any actor, including draws
  // for tasks where the trial will ultimately have no query opportunity.
  function commitTrialTape() {
    const ids = chronological ? Array.from({ length: binding.evaluation }, (_, i) => 'window-' + (binding.train + i + 1))
      : tasks.filter(({ task }) => task.phase === 'eval').map(({ task }) => task.id);
    const file = join(output, 'trial-tape.json');
    const metadata = { version: sourceId, panel: binding.panel, program: binding.program, tenantId };
    if (collectDeclared && !equal(readdirSync(output).sort(), ['panel.json', 'trial-tape.json']))
      throw Error('collection requires a fresh declaration without any results');
    const bytes = collectDeclared ? readFileSync(file) : Buffer.from(JSON.stringify({
      ...metadata, ...(single ? { routeDraw: randomBytes(6).readUIntBE(0, 6) } : {}),
      draws: Object.fromEntries(ids.map(id => [id, randomBytes(6).readUIntBE(0, 6)])),
    }));
    // In single mode bind the bytes now but decode only after saving the proposal.
    function reveal() {
      const tape = JSON.parse(bytes), { draws, routeDraw } = tape;
      const numbers = Object.values(draws).concat(single ? [routeDraw] : []);
      if (!equal(tape, { ...metadata, draws, ...(single ? { routeDraw } : {}) }) || !equal(Object.keys(draws), ids)
        || numbers.some(n => !Number.isSafeInteger(n) || n < 0 || n >= 2 ** 48))
        throw Error('invalid declared release tape');
      return tape;
    }
    const trialTapeDigest = createHash('sha256').update(bytes).digest('hex');
    const declaration = { ...study, signalTrial, trialTapeDigest };
    const panelFile = join(output, 'panel.json');
    if (collectDeclared) {
      const recorded = readFileSync(panelFile);
      if (createHash('sha256').update(recorded).digest('hex') !== pin.split('=')[1]
        || !equal(JSON.parse(recorded), declaration)) throw Error('release declaration does not match external pin or current program');
      return single ? reveal : reveal().draws;
    }
    writeFileSync(file, bytes, { flag: 'wx', flush: true });
    save(panelFile, declaration);
    // Expose a receipt to an independent caller before any outcomes exist.
    // Keeping this digest in the archive alone would not detect replacement.
    const panelDigest = createHash('sha256').update(JSON.stringify(declaration)).digest('hex');
    process.stderr.write(JSON.stringify({ event: 'paired-query-declared', panel: binding.panel, panelDigest }) + '\n');
    return reveal().draws;
  }
  const stamp = () => ({ ...process.cpuUsage(), wall: performance.now() });
  function stopForSupport({ index, totalRuns, prefixHead, registryDigest, supportBound }, start) {
    const end = stamp();
    process.exitCode = 2; // Intentional incomplete registry, never a successful collection.
    process.stderr.write(JSON.stringify({ event: 'single-collection-stopped', reason: 'support-target-unreachable',
      index, totalRuns, prefixHead, registryDigest, supportBound, inference: null, promotionAuthorized: false,
      stopMeter: { cpuMs: (end.user - start.user + end.system - start.system) / 1000, wallMs: end.wall - start.wall } }) + '\n');
  }
  if (single && collectDeclared && !session) {
    const start = stamp();
    const { recoverSinglePrefix } = await import('./lib/score-single-registry.mjs');
    const { createSingleRouter, singleTrainingContext } = await import('../src/runtime/file-single-route.ts');
    const audit = recoverSinglePrefix(registryPath.slice(pathFlag.length), registryPin.split('=')[1],
      output, pin.split('=')[1]);
    if (audit.supportBound?.impossible) return stopForSupport(audit, start);
    const router = createSingleRouter(audit.totalRuns, study.singleRoute);
    // The online update and the independent likelihood calculation use
    // different recursions. Never install the scorer's estimate as a prior.
    const transferWindows = binding.history
      ? (await import('../src/runtime/file-adaptive-window-budget.ts')).transferWindows : undefined;
    let prior, frozen, shuffled;
    function observeCalendar({ feedback, windowTransfer, terminal }) {
      if (!equal(windowTransfer, prior)) throw Error('unmatched previous window prior');
      router.observe(feedback);
      if (transferWindows && feedback.index + 1 < audit.totalRuns) {
        prior = transferWindows(prior, feedback.head, terminal);
        if (audit.prospective) {
          if (feedback.index === 1) frozen = prior.weights.slice();
          shuffled = transferWindows(shuffled, feedback.head, [...terminal.slice(15), ...terminal.slice(0, 15)]);
        }
      }
    }
    function currentPrior(expected) {
      if (!equal(prior, expected)) throw Error('independent calendar history diverged');
      return prior;
    }
    async function applyPriorSelection(pending) {
      if (!audit.prospective || !prior || prior.heads.length !== 3 || !frozen || !shuffled)
        throw Error('invalid prior selection boundary');
      const { commitHistoryPrior } = await import('./lib/commit-history-prior.mjs');
      const chosen = await commitHistoryPrior(pending, { transfer: prior,
        reset: { ...prior, weights: [.25, .25, .25, .25] }, frozen: { ...prior, weights: frozen }, shuffled },
        audit.tracking, audit.paired, audit.monitored);
      prior = chosen.windowTransfer;
      return chosen;
    }
    for (const row of audit.history) {
      const { feedback, draw, plans } = row;
      if (!equal(router.commit(feedback.runId, feedback.context), plans) || router.assign(draw) !== feedback.selected)
        throw Error('recovered single-route proposal differs from the original');
      observeCalendar(row);
    }
    if (!equal(router.snapshot(), audit.snapshot)) throw Error('unmatched single-route memory');
    process.stderr.write(JSON.stringify({ event: 'single-prefix-recovered', registryDigest: audit.registryDigest,
      index: audit.index, feasibility: audit.feasibility, supportBound: audit.supportBound }) + '\n');
    session = { start, router, singleTrainingContext, index: audit.index, prefixHead: audit.prefixHead,
      observeCalendar, currentPrior, applyPriorSelection, priorSelection: audit.priorSelection,
      windowTransfer: currentPrior(audit.expectedTransfer),
      advance: audit.advance, totalRuns: audit.totalRuns, registryDigest: audit.registryDigest };
  }
  if (chronological && collectDeclared) {
    if (session.index !== binding.history.index) throw Error('out-of-order historical calendar');
    if (session.priorSelection) {
      const chosen = await session.applyPriorSelection(session.priorSelection);
      session.windowTransfer = chosen.windowTransfer;
      session.priorReceiptDigest = chosen.digest;
    }
    const loaded = adaptiveReleasePanel(panelId);
    if (!equal(loaded.binding, binding)) throw Error('historical inputs differ from declaration');
    ({ tasks, scopes } = loaded);
  }
  // A stopped prefix does not even open the next calendar's ticket file.
  const committedTape = pairedTrial ? commitTrialTape() : null;
  if (chronological && declareOnly) return;
  let trialDraws = single ? null : (typeof committedTape === 'function' ? null : committedTape);
  async function restoreShadow() {
    const start = stamp();
    const { recoverShadowPrefix } = await import('./score-file-signal-release.mjs');
    const { createFirstVetoAdvisor } = await import('../src/runtime/file-first-veto-advisor.ts');
    const { totalRuns, index, registryDigest, prefixHead, snapshot, feedback, advance, feasibility, routeSnapshot, routeFeedback } = recoverShadowPrefix(
      registryPath.slice('--shadow-registry='.length), registryPin.split('=')[1], output, pin.split('=')[1]);
    if (routed !== !!routeSnapshot) throw Error('route and registry version disagree');
    const router = routed ? (await import('../src/runtime/file-veto-router.ts')).createVetoRouter(totalRuns) : undefined;
    if (router) {
      for (const [i, row] of routeFeedback.entries()) {
        router.commit(row?.priorId ?? null, row?.input ?? null);
        router.observe(i, row);
      }
      if (!equal(router.snapshot(), routeSnapshot) || routeSnapshot.cursor !== index)
        throw Error('inconsistent recovered route memory');
    }
    const advisor = createFirstVetoAdvisor(totalRuns);
    for (const [i, row] of feedback.entries()) advisor.observe(i, row);
    const actual = advisor.snapshot();
    if (!equal(actual, snapshot) || actual.cursor !== index) throw Error('inconsistent recovered shadow state');
    process.stderr.write(JSON.stringify({ event: 'shadow-prefix-recovered', registryDigest, index, feasibility }) + '\n');
    return { advisor, router, advance, totalRuns, registryDigest, index, prefixHead, start };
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
  const restored = single && session ? { start: session.start, end: stamp() } : null;
  const advise = shadowVeto && session ? prepareAdvice(session) : undefined;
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
    if (routed) {
      // Choose a continuation program before the draw. The guarded program
      // may still draw skip. Never replace its ticket or change its law.
      const state = session.router.checkpoint();
      if (state.cursor !== session.index) throw Error('unexpected route cursor');
      const plans = session.router.commit(suggestion.shadow.priorId, suggestion.shadow.input);
      const selected = session.index >= state.trainingRuns && plans?.full.guarded ? 'guarded' : 'priced';
      suggestion.route = { version: study.routeVeto, state, plans, selected,
        routeProbabilities: target ? { guarded: Number(selected === 'guarded'), priced: Number(selected === 'priced') } : null,
        assignmentProbabilities: !target ? null : selected === 'guarded'
          ? { immediate: .5, delayed: .25, skip: .25 } : { immediate: 0, delayed: 0, skip: 1 },
        readProbability: !target ? null : selected === 'guarded' ? .75 : 0 };
    }
    vetoLock = { version: study.firstVeto, runId, target, ...suggestion, hostCpu: process.cpuUsage(), wall: performance.now() };
    save(join(output, 'first-veto.json'), vetoLock);
  }

  // Publish the selected worker's receipts before the alternative can
  // finish. A reported score is never an input to the registry.
  function publishRoute(branch, trajectory) {
    const selected = vetoLock.route.selected;
    const policy = selected === 'guarded' ? signalRelease : forecastRelease;
    if (branch !== 'full-value-' + selected + '-trial') throw Error('wrong primary route');
    const { registryDigest, index, prefixHead } = vetoLock.shadow;
    save(join(output, 'routed-outcome.json'), {
      version: study.routeVeto, runId, registryDigest, index, prefixHead, selected, branch, policy,
      lockDigest: createHash('sha256').update(JSON.stringify(vetoLock)).digest('hex'),
      head: trajectory.head, decisions: trajectory.events.slice(binding.train).map(e => ({
        taskId: e.taskId, priorId: e.originalReceipt.id, queryId: e.queryReceipt.id,
        eventId: e.eventId, outcome: e.outcome, queryOperationId: e.evidence.queryOperationId ?? null,
        queryAttempts: e.evidence.queryAttemptIds ?? [],
        read: e.queryReceipt.chosenModel, actionId: e.receipt.id, action: e.receipt.chosenModel,
        operationId: e.operationId, attempts: e.attemptIds,
      })), hostCpu: process.cpuUsage(), wall: performance.now(),
    });
  }

  async function collect(mode, information, variant) {
    if (adaptiveProgramDigest() !== binding.program) throw Error('actor sources changed between branches');
    const downstreamTrial = variant === 'downstream-trial';
    const allocate = downstreamTrial || variant === 'directed-trial';
    const age = variant === 'age' || variant === 'age-trial';
    let forecast = variant === 'priced-trial' || single;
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
    const name = single ? 'full-value-single-trial' : mode + '-' + information + (variant ? '-' + variant : '');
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
              && !window.hull?.decision?.skip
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
    async function chooseRelease() {
      const start = { actorCpu, hostCpu: process.cpuUsage(), wall: clock.wall() };
      const { index, totalRuns, registryDigest, prefixHead, router, singleTrainingContext } = session;
      const panelDigest = pin.split('=')[1];
      const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
      const { inspectTrajectoryOutcome } = await import('./file-trajectory-evidence.mjs');
      const prefix = exportFileTrajectory(JSON.parse(readFileSync(join(workspace, 'state.json'))));
      if (prefix.tenantId !== tenantId || prefix.events.length !== binding.train) throw Error('wrong training prefix');
      const changes = prefix.events.map((e, i) => {
        const raw = e.evidence.raw;
        if (e.taskId !== tasks[i].task.id || raw.task.phase !== 'train' || e.queryReceipt.chosenModel !== 'none'
          || !inspectTrajectoryOutcome(e, prefix.operations).ok
          || !equal(raw.baseline, tasks[i].baseline) || !equal(raw.observation.files, tasks[i].files))
          throw Error('unverified common training result');
        return scopes.reduce((bits, scope) => 2 * bits + Number(raw.baseline[scope] !== raw.observation.files[scope]), 0);
      });
      const plans = router.commit(runId, singleTrainingContext(changes));
      const contract = { candidates: { guarded: signalRelease, priced: forecastRelease },
        metric: 'file-change.v1', evaluationTasks: binding.evaluation, actionAttemptsPerTask: binding.actionAttempts,
        modelTokens: binding.modelTokens, remainingReads: binding.informationBudget,
        perTask: binding.taskBudget, selection: binding.taskBudget, returnBounds: [-51.25, 173.25] };
      const history = session.windowTransfer ? { windowTransfer: session.windowTransfer } : {};
      const proposal = { version: study.singleRoute, runId, panelDigest, index, totalRuns, registryDigest, prefixHead, ...history,
        ...(session.priorReceiptDigest ? { priorReceiptDigest: session.priorReceiptDigest } : {}),
        restored, trainingHead: prefix.head, changes, contract, plans, hostCpu: process.cpuUsage(), wall: clock.wall() };
      save(join(output, 'proposal.json'), proposal);
      const tape = typeof committedTape === 'function' ? committedTape() : committedTape;
      const { routeDraw, draws } = tape;
      trialDraws = draws;
      const selected = router.assign(routeDraw);
      const propensity = selected === 'guarded' ? plans.probabilities.full : 1 - plans.probabilities.full;
      const selection = { version: study.singleRoute, runId, panelDigest, start, proposalDigest: hash(proposal),
        selected, propensity, routeDraw, hostCpu: process.cpuUsage(), wall: clock.wall() };
      save(join(output, 'selection.json'), selection);
      forecast = selected === 'priced';
      config.signalTrial = forecast ? forecastRelease : signalRelease;
      const result = await send({ stage: 'select-release', version: config.signalTrial, ...history });
      if (result.selectedRelease !== config.signalTrial || !result.actorCpu
        || !equal(result.windowTransfer, session.windowTransfer)) throw Error('unconfirmed release selection');
      const applied = { ...result, hostCpu: process.cpuUsage(), wall: clock.wall(), lockDigest: hash(selection) };
      save(join(output, 'selection-applied.json'), applied);
      if (applied.wall - start.wall > binding.taskBudget.wallMs
        || ['user', 'system'].reduce((n, k) => n + applied.actorCpu[k] - start.actorCpu[k]
          + applied.hostCpu[k] - start.hostCpu[k], 0) / 1000 > binding.taskBudget.cpuMs)
        throw Error('over-budget single-route selection');
    }
    try {
      const opened = await send({ stage: 'open', config, signalBarrier, ...(single ? { singleRoute: true } : {}) });
      if (opened.opened !== true || !opened.actorCpu) throw Error('missing actor CPU baseline');
      // Record both processes before the first metered task. A combined counter
      // alone cannot distinguish process startup from the first decision.
      save(join(root, 'open.json'), {
        version: 'adaptive-resource-open.v1', branch: name, tenantId, program: binding.program,
        actorCpu: opened.actorCpu, hostCpu: process.cpuUsage(), wall: clock.wall(),
      });
      for (const [index, { task, draw, earlyFiles, files }] of tasks.entries()) {
        if (single && index === binding.train) await chooseRelease();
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
        // Pause only between tasks. If v1 was selected at the barrier, finish
        // this v2 audit date, then publish v1 before the next v2 task starts.
        if (routed && forecast && vetoLock?.target?.taskId === task.id && vetoLock.route.selected === 'guarded')
          await collect('full', 'value', 'guarded-trial');
      }
      const resources = await send({ stage: 'close' });
      // The actor closes its own IPC channel in the reply's send callback.
      closing = true;
      if (adaptiveProgramDigest() !== binding.program) throw Error('actor sources changed during replay');
      save(join(root, 'resources.json'), resources);
      const state = JSON.parse(readFileSync(join(workspace, 'state.json')));
      const trajectory = exportFileTrajectory(state);
      const bytes = gzipSync(JSON.stringify(trajectory));
      writeFileSync(join(output, name + '.json.gz'), bytes, { flag: 'wx', flush: true });
      if (routed && (forecast || variant === 'guarded-trial')) {
        if (forecast && !vetoLock) lockVeto(null);
        if (variant === vetoLock.route.selected + '-trial') publishRoute(name, trajectory);
      }
    } finally {
      if (!closing && worker.connected && worker.exitCode === null) worker.disconnect();
      await exit;
    }
  }

  if (single) {
    if (declareOnly) return;
    await collect('full', 'value', 'single-trial');
    if (study.analysis !== firstVetoAnalysisDigest()) throw Error('analysis changed during single-route collection');
    const start = stamp();
    const admission = session.advance();
    const { index, prefixHead, next, snapshot, supportBound } = admission;
    session.observeCalendar(admission);
    if (!equal(next ? session.router.checkpoint() : session.router.snapshot(), snapshot))
      throw Error('single-route recovery divergence');
    if (next && supportBound?.impossible) return stopForSupport(admission, start);
    const windowTransfer = next ? session.currentPrior(admission.expectedTransfer) : undefined;
    if (next && throughRegistry) return {
      args: [next.panel, next.root, adaptiveRoute ? '--adaptive-route' : '--single-route', '--through-registry', '--collect-declared',
        '--panel-sha256=' + next.panelDigest, registryPath, registryPin],
      session: { ...session, index, prefixHead, start, windowTransfer, priorSelection: admission.priorSelection },
    };
    const end = stamp();
    process.stderr.write(JSON.stringify({ event: next ? 'single-calendar-admitted' : 'single-registry-collected',
      registryDigest: session.registryDigest, index, prefixHead, supportBound, independentScoreRequired: true,
      finalAdmission: { cpuMs: (end.user - start.user + end.system - start.system) / 1000, wallMs: end.wall - start.wall } }) + '\n');
    return;
  }
  if (!declareOnly) {
    if (shadowVeto) {
      await collect('full', 'value', 'priced-trial');
      if (!vetoLock) lockVeto(null);
      if (routed && vetoLock.route.selected === 'priced') await collect('full', 'value', 'guarded-trial');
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
      if (!routed) await collect('full', 'value', 'guarded-trial');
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
  if (throughRegistry || routed && collectDeclared) {
    // No on-disk cache is trusted. A new invocation audits its entire
    // completed prefix. In one invocation each new archive is admitted once.
    const start = stamp();
    const { index, prefixHead, next, feedback, checkpoint, finalSnapshot,
      routeFeedback, routeCheckpoint, finalRouteSnapshot } = session.advance();
    if (routed) {
      session.router.observe(session.index, routeFeedback);
      if (!equal(session.router.checkpoint(), routeCheckpoint) || !next && !equal(session.router.snapshot(), finalRouteSnapshot))
        throw Error('route memory differs after feedback');
    }
    session.advisor.observe(session.index, feedback);
    if (!equal(session.advisor.checkpoint(), checkpoint) || !next && !equal(session.advisor.snapshot(), finalSnapshot))
      throw Error('shadow state differs after feedback');
    if (next && throughRegistry) return { args: [next.panel, next.root, routed ? '--route-veto' : '--shadow-veto', '--through-registry', '--collect-declared',
      '--panel-sha256=' + next.panelDigest, registryPath, registryPin],
      session: { ...session, index, prefixHead, start } };
    const end = stamp();
    const event = next ? 'routed-calendar-admitted' : routed ? 'routed-registry-collected' : 'shadow-registry-collected';
    process.stderr.write(JSON.stringify({ event, registryDigest: session.registryDigest,
      index, prefixHead, finalAdmission: { cpuMs: (end.user - start.user + end.system - start.system) / 1000,
        wallMs: end.wall - start.wall }, independentScoreRequired: true }) + '\n');
  }
}

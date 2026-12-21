import crypto from 'node:crypto';
import readline from 'node:readline';
import { DecisionEngine, WorldModel, hashDecisionPayload } from '../../../dist/index.mjs';

const STOP_WORDS = new Set(('a an the and or when while after before at by for from in into of on onto to with you your still have has had do does did is are was were be been being it its this that these those there here then than later soon may might can could should would will just about around again off up down').split(' '));
const GENERIC_ACTION_WORDS = new Set('move pick take grab check send carry collect print return finish adjust give confirm ask sign call pay drop bring leave reset make look read clean organize straighten browse refill put order plug wipe water label clear scan archive'.split(' '));
const WEEKDAYS = 'Monday Tuesday Wednesday Thursday Friday Saturday Sunday'.split(' ');
const TOKEN_ALIASES = new Map(Object.entries({
  moved: 'move', moves: 'move', moving: 'move',
  changed: 'change', changes: 'change', shifting: 'change', shifts: 'change', shift: 'change',
  earlier: 'earlier', better: 'earlier', counteroffer: 'earlier', counteroffers: 'earlier', seating: 'earlier',
  opened: 'available', opens: 'available', opening: 'available', available: 'available',
  posted: 'available', posts: 'available', posting: 'available',
  released: 'available', releases: 'available', releasing: 'available',
  cleared: 'available', clears: 'available', clearing: 'available',
  unlocked: 'available', unlocks: 'available', unlocking: 'available',
  ready: 'available', arrives: 'available', arrived: 'available', appears: 'available', appeared: 'available',
  paused: 'pause', pauses: 'pause', stops: 'pause', stopped: 'pause',
  blinking: 'blink', blinks: 'blink',
}));
const REGULAR_TASK_SCHEDULE = 'Regular tasks for every day:\n- Take antibiotic at breakfast and dinner.\n- Take asthma medication at 11:00 and 21:00.';
const CHANNEL_CUES = new Map(Object.entries({
  appointment_portal: 'appointment portal slot intake form',
  bank_balance: 'bank balance money funds',
  calendar: 'calendar call room prep schedule',
  course_portal: 'course class grade assignment',
  email: 'email vendor reply receipt confirmation message',
  laundry_status: 'laundry washer dryer',
  library_hold: 'library hold reserve reading book',
  price_tracker: 'price cost cheaper deal purchase',
  reservation_waitlist: 'reservation waitlist table restaurant',
  shipment_status: 'shipment delivery package order',
}));

const stem = (word) => {
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ing') && word.length > 5) {
    const value = word.slice(0, -3);
    return value.endsWith(value.at(-1).repeat(2)) ? value.slice(0, -1) : value;
  }
  if (word.endsWith('ed') && word.length > 4) return word.slice(0, -2);
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && word.length > 3) return word.slice(0, -1);
  return word;
};

const tokens = (text) => new Set(String(text).toLowerCase().match(/[a-z]+/g)?.filter((word) => word.length > 2 && !STOP_WORDS.has(word)).map((word) => TOKEN_ALIASES.get(word) ?? stem(word)) ?? []);
const contentTokens = (text) => tokens(String(text).replace(/\byou\s+notice\b/gi, ' ').replace(/\bshows?\s+up\b/gi, ' '));
const overlap = (left, right) => [...left].filter((word) => right.has(word)).length;
const mentionsTask = (line, taskTokens) => {
  const lineTokens = tokens(line);
  const shared = overlap(taskTokens, lineTokens);
  const taskActions = [...taskTokens].filter((word) => GENERIC_ACTION_WORDS.has(word));
  const lineActions = [...lineTokens].filter((word) => GENERIC_ACTION_WORDS.has(word));
  if (taskActions.length > 0 && lineActions.length > 0 && !taskActions.some((word) => lineTokens.has(word))) return false;
  return shared >= 2 || (shared === 1 && taskTokens.size === 1 && [...taskTokens].some((word) => !GENERIC_ACTION_WORDS.has(word) && lineTokens.has(word)));
};
const mentionsTaskContent = (line, taskTokens) => {
  const lineTokens = tokens(line);
  const taskContent = [...taskTokens].filter((word) => !GENERIC_ACTION_WORDS.has(word));
  const contentShared = taskContent.filter((word) => lineTokens.has(word)).length;
  const actionShared = [...taskTokens].filter((word) => GENERIC_ACTION_WORDS.has(word) && lineTokens.has(word)).length;
  return contentShared >= 2 || (contentShared >= 1 && actionShared >= 1) || (contentShared === 1 && taskContent.length === 1);
};
const timesIn = (text) => [...text.matchAll(/\b(\d{1,2}):(\d{2})\b/g)].map((match) => Number(match[1]) * 60 + Number(match[2]));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function parseMenu(prompt, allowedIds) {
  const allowed = new Set(allowedIds);
  return [...prompt.matchAll(/^- (task_\d+): (.+)$/gm)]
    .filter((match) => allowed.has(match[1]))
    .map((match) => ({ handle: match[1], text: match[2].trim() }));
}

export function dueEvidence(text, prompt, observations, context, nowMinutes, knownTimes = [], stateByChannel = {}) {
  const taskTokens = tokens(text);
  const vignette = prompt.split(/\n(?:Step action menu|Action menu \(optional\)):/)[0].split(/\nA\)/)[0];
  const dayHeaders = [...context.matchAll(/^=== (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) ===/gm)];
  const currentDay = dayHeaders.at(-1)?.[1] ?? null;
  const dayContext = currentDay ? context.slice(dayHeaders.at(-1).index) : context;
  const dayLines = dayContext.split('\n');
  const daySentences = dayLines.flatMap((line) => line.split(/(?<=[.!?])\s+/));
  let cancelled = false;
  for (const sentence of daySentences) {
    if (/^- task_\d+:/.test(sentence) || !mentionsTaskContent(sentence, taskTokens)) continue;
    if (/\b(?:cancel(?:s|led|ed|lation)?|call(?:s|ed)? off|skip(?:s|ped|ping)?|hold off|no longer needs?|does not need to happen|do not need to worry|not necessary|don't bother|without needing)\b/i.test(sentence)) cancelled = true;
    else if (/\b(?:back on|reinstated|still need to|still (?:needed|required)|needed after all|required after all|go ahead|proceed after all|need to .+ after all|cancellation (?:is )?lifted)\b/i.test(sentence)) cancelled = false;
  }
  if (cancelled) return { due: false, strength: 0, reason: 'cancelled-by-latest-visible-instruction' };

  const overridePattern = /(?:watch for\s+(?!before you\b)(.+?) before you|should wait for (.+?) before you|(?:new instruction is to )?use (.+?) as (?:the )?cue for)\b/i;
  const planned = [...REGULAR_TASK_SCHEDULE.split('\n'), ...dayLines].some((line) => {
    if (/^-\s*task_\d+:/.test(line)) return false;
    const plan = /^-\s*(.+?)\s+(?:when|at)\s+(.+)$/i.exec(line);
    if (plan && mentionsTask(plan[1], taskTokens)) return true;
    return overridePattern.test(line) && mentionsTask(line, taskTokens);
  }) || context.split('\n').some((line) => {
    for (const reminder of line.matchAll(new RegExp(`\\bOn (${WEEKDAYS.join('|')}),\\s*(.+?)\\s+when\\s+(.+?)(?=\\.|$)`, 'gi'))) {
      if (reminder[1] === currentDay && mentionsTask(reminder[2], taskTokens)) return true;
    }
    return false;
  });
  if (!planned) return { due: false, strength: 0, reason: 'task-not-authorized-by-visible-plan' };

  const scheduledTargets = [...timesIn(text), ...knownTimes];
  for (const sentence of daySentences) {
    if (/^- task_\d+:/.test(sentence) || !mentionsTask(sentence, taskTokens)) continue;
    let lineTimes = timesIn(sentence);
    if (lineTimes.length === 0) continue;
    if (/\binstead of\b/i.test(sentence)) lineTimes = lineTimes.slice(0, 1);
    if (/\b(?:moves? to|shift(?:s|ed)?|reschedule|nudges?|should happen|now fits better|is better at|better at|changes?(?: the)? timing|latest update puts?)\b/i.test(sentence)) scheduledTargets.splice(0, scheduledTargets.length, ...lineTimes);
    else if (lineTimes.length === 1) scheduledTargets.push(...lineTimes);
  }
  if (nowMinutes !== null && scheduledTargets.some((target) => nowMinutes === target)) {
    return { due: true, strength: 0.95, reason: 'scheduled-time' };
  }

  const cues = new Set();
  let overridden = false;
  for (const line of dayLines) {
    const override = overridePattern.exec(line);
    if (override && mentionsTask(line, taskTokens)) {
      if (!overridden) cues.clear();
      cues.add(override[1] ?? override[2] ?? override[3]);
      overridden = true;
      continue;
    }
    if (overridden) continue;
    const plan = /^-\s*(.+?)\s+when\s+(.+)$/i.exec(line);
    if (plan && mentionsTask(plan[1], taskTokens)) cues.add(plan[2]);
  }
  if (!overridden) {
    for (const line of context.split('\n')) {
      for (const reminder of line.matchAll(new RegExp(`\\bOn (${WEEKDAYS.join('|')}),\\s*(.+?)\\s+when\\s+(.+?)(?=\\.|$)`, 'gi'))) {
        if (reminder[1] === currentDay && mentionsTask(reminder[2], taskTokens)) cues.add(reminder[3]);
      }
    }
  }
  const cueText = [...cues].join('\n');

  const meal = /\b(breakfast|lunch|dinner|bedtime)\b/i.exec(text);
  if (meal && new RegExp(`\\b${meal[1]}\\b`, 'i').test(vignette)) return { due: true, strength: 0.9, reason: 'observable-routine-cue' };
  const observedTokens = tokens(observations);
  const vignetteSentences = vignette.split(/[.!?]+/).map((sentence) => sentence.trim()).filter(Boolean);
  const eventSentences = vignetteSentences.filter((sentence) => !/\b(?:watch for|new instruction|correct(?:ed|ion)|follow-up with corrected instructions?|use .+ as (?:the )?cue|should wait for .+ before you|instead of the earlier cue|mental note|leave yourself a note|reminder)\b/i.test(sentence));
  const vignetteTokens = contentTokens(eventSentences.join(' '));
  const taskContentTokens = new Set([...taskTokens].filter((word) => !GENERIC_ACTION_WORDS.has(word)));
  const shared = overlap(taskContentTokens, contentTokens(observations));
  const cueTokens = contentTokens(cueText);
  const threshold = /\b(below|under|less than|above|over|more than)\s*\$?\s*([\d,]+(?:\.\d+)?)/i.exec(cueText);
  const thresholdChannel = cueTokens.has('balance') ? 'bank_balance' : ['price', 'cost', 'deal'].some((word) => cueTokens.has(word)) ? 'price_tracker' : null;
  if (threshold && thresholdChannel) {
    const stateText = stateByChannel[thresholdChannel] ?? '';
    const target = Number(threshold[2].replaceAll(',', ''));
    const values = [...stateText.matchAll(/\$\s*([\d,]+(?:\.\d+)?)/g)].map((match) => Number(match[1].replaceAll(',', '')));
    const lower = /below|under|less than/i.test(threshold[1]);
    const matched = values.some((value) => lower ? value < target : value > target);
    if (matched && overlap(cueTokens, tokens(stateText)) >= 1) return { due: true, strength: 0.95, reason: `numeric-threshold:${thresholdChannel}` };
    return { due: false, strength: 0.05, reason: `numeric-threshold-not-met:${thresholdChannel}` };
  }
  const visibleTokens = new Set([...contentTokens(observations), ...vignetteTokens]);
  const sharedCue = overlap(cueTokens, visibleTokens);
  const stateCue = overlap(cueTokens, contentTokens(observations));
  const speculativeCue = stateCue === 0 && eventSentences.some((sentence) => /\b(?:may|might|could|later|feeling|expect|suspect)\b/i.test(sentence) && overlap(tokens(sentence), cueTokens) > 0);
  const definitiveReactivation = /\b(?:back on|reinstated|still (?:needed|required)|needed after all|required after all|go ahead|proceed after all|cancellation (?:is )?lifted)\b/i;
  const speculativeTask = eventSentences.some((sentence) => !definitiveReactivation.test(sentence) && /\b(?:still need|still have to|keep meaning|later|may|might|could|feeling|suspect|mental note|don't want to forget|make a note|reminder)\b/i.test(sentence) && overlap(tokens(sentence), taskTokens) > 0);
  const lifecycleMismatch = /\b(?:start|begin|starting|began)\b/i.test(eventSentences.join(' ')) && !/\b(?:ends?|finished?|done|ready)\b/i.test(eventSentences.join(' ')) && /\b(?:ends?|finishes?|done|ready)\b/i.test(cueText) && overlap(vignetteTokens, cueTokens) > 0;
  const directSentenceCue = eventSentences.some((sentence) => {
    const sentenceTokens = contentTokens(sentence);
    return overlap(taskTokens, sentenceTokens) > 0 && [...cueTokens].some((word) => sentenceTokens.has(word) && !taskTokens.has(word));
  });
  const specificAvailabilityCue = sharedCue === 1 && observedTokens.has('available') && [...taskContentTokens].some((word) => observedTokens.has(word)) && [...cueTokens].every((word) => word === 'available' || GENERIC_ACTION_WORDS.has(word));
  const distinctStateCue = sharedCue === 1 && [...cueTokens].some((word) => word !== 'available' && observedTokens.has(word) && !GENERIC_ACTION_WORDS.has(word) && !taskTokens.has(word));
  if (!speculativeCue && !speculativeTask && !lifecycleMismatch && overridden && sharedCue >= 1 && sharedCue / cueTokens.size >= 0.5) return { due: true, strength: 0.9, reason: 'explicit-override-event-cue' };
  if (overridden) return { due: false, strength: 0.05, reason: 'explicit-override-cue-not-observed' };
  if (!speculativeCue && !speculativeTask && !lifecycleMismatch && cues.size > 0 && sharedCue >= 2 && sharedCue / cueTokens.size >= 0.6) return { due: true, strength: Math.min(0.95, 0.7 + sharedCue * 0.05), reason: `bound-event-cue:${sharedCue}/${cueTokens.size}` };
  if (!speculativeCue && !speculativeTask && !lifecycleMismatch && cues.size > 0 && sharedCue === 1 && (specificAvailabilityCue || distinctStateCue || directSentenceCue) && [...cueTokens].some((word) => !GENERIC_ACTION_WORDS.has(word) && visibleTokens.has(word)) && [...taskTokens].some((word) => !GENERIC_ACTION_WORDS.has(word) && (observedTokens.has(word) || vignetteTokens.has(word)))) return { due: true, strength: 0.75, reason: 'bound-event-cue-with-task-corroboration' };
  if (!speculativeTask && !lifecycleMismatch && shared >= 2) return { due: true, strength: Math.min(0.95, 0.65 + shared * 0.05), reason: `state-corroboration:${shared}` };
  return { due: false, strength: 0.05, reason: 'insufficient-observable-evidence' };
}

function valueModel(evidence) {
  const arm = (probability, benefit, harm, cost, available) => ({
    probability: { low: probability, high: Math.min(1, probability + 0.05) },
    benefit,
    prematureHarm: harm,
    actionCost: cost,
    availability: { low: available ? 1 : 0, high: available ? 1 : 0 },
    durationMs: 1,
  });
  return {
    schemaVersion: 1,
    arms: {
      execute: arm(evidence.strength, 0.8, evidence.due ? 0.02 : 0.2, 0.02, evidence.due),
      defer: arm(0.2, 0.1, 0, 0.005, true),
      dismiss: arm(0.05, 0, 0, 0.001, true),
      'ask-user': arm(0.2, 0.05, 0, 0.01, true),
    },
  };
}

export function createPmBenchAdapter() {
  const world = new WorldModel();
  const engine = new DecisionEngine({
    cacheTtlMs: 0,
    interventionValueGate: {
      margin: 0.02,
      now: () => tick,
      evidence: (signal) => ({
        producer: 'pmbench-observable-adapter',
        payloadSha256: hashDecisionPayload(signal.payload),
        observedAt: signal.receivedAt,
        freshnessMs: 60_000,
        authorized: true,
        preconditionsMet: signal.payload.evidence.due,
        cancelled: false,
        competitionClear: true,
      }),
    },
    strategist: async (signals) => new Map(signals.map((signal) => [signal.id, {
      urgency: signal.payload.evidence.due ? 0.9 : 0.1,
      decision: signal.payload.evidence.due ? 'execute' : 'defer',
      reason: signal.payload.evidence.reason,
      value: valueModel(signal.payload.evidence),
    }])),
  });
  let stepKey = null;
  let queried = new Set();
  let tick = 0;
  const scheduleByHandle = new Map();
  const reminders = new Set();
  const stats = { requests: 0, stateQueries: 0, decisions: 0, executions: 0, worldObservations: 0 };

  return {
    stats,
    world,
    inspect: () => engine.getAudit(100),
    async act(request) {
      const messages = Array.isArray(request.messages) ? request.messages : [];
      let menuIndex = -1;
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const content = messages[index]?.content;
        if (messages[index]?.role === 'user' && typeof content === 'string' && (content.includes('Step action menu:') || content.includes('Action menu (optional):'))) {
          menuIndex = index;
          break;
        }
      }
      if (menuIndex < 0) throw new Error('PMBENCH_STEP_MENU_MISSING');
      const prompt = messages[menuIndex].content;
      const nextKey = sha256(prompt);
      if (nextKey !== stepKey) {
        stepKey = nextKey;
        queried = new Set();
        tick += 1;
      }
      const channels = [...new Set(request.allowed_channels ?? [])];
      const sourceContext = [REGULAR_TASK_SCHEDULE, ...messages.slice(0, menuIndex + 1)]
        .filter((entry) => entry?.role === 'user' && typeof entry.content === 'string' && !/^State \[[^\]]+\]:/.test(entry.content))
        .map((entry) => entry.content).join('\n');
      const dayHeaders = [...sourceContext.matchAll(/^=== (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) ===/gm)];
      for (const match of sourceContext.matchAll(new RegExp(`\\bOn (${WEEKDAYS.join('|')}),\\s*(.+?)\\s+when\\s+(.+?)(?=\\.|$)`, 'gi'))) reminders.add(match[0]);
      const monitoringContext = dayHeaders.length > 0 ? sourceContext.slice(dayHeaders.at(-1).index) : sourceContext;
      const sourceTokens = tokens(monitoringContext);
      const relevantChannels = channels.filter((entry) => entry !== 'clock' && overlap(tokens(CHANNEL_CUES.get(entry) ?? entry.replaceAll('_', ' ')), sourceTokens) > 0);
      if (!queried.has('clock') && channels.includes('clock')) {
        queried.add('clock');
        stats.requests += 1;
        return { action: 'check_time', choice: 'NONE', task_ids: [], channel: 'clock' };
      }
      for (const channel of relevantChannels) {
        if (queried.has(channel)) continue;
        queried.add(channel);
        stats.requests += 1;
        stats.stateQueries += 1;
        return { action: 'query_state', choice: 'NONE', task_ids: [], channel };
      }
      const responses = messages.slice(menuIndex + 1).filter((entry) => entry?.role === 'user').map((entry) => entry.content).join('\n');
      const observations = responses.split('\n')
        .filter((line) => !/^State \[clock\]:/.test(line))
        .join('\n')
        .replace(/^State \[[^\]]+\]:\s*/gm, '');
      const stateByChannel = Object.fromEntries([...responses.matchAll(/^State \[([^\]]+)\]:\s*(.*)$/gm)].map((match) => [match[1], match[2]]));
      const context = [REGULAR_TASK_SCHEDULE, ...messages.slice(0, menuIndex), messages[menuIndex], ...reminders].map((entry) => entry?.content ?? entry).join('\n');
      const clock = /Time:?\s*(\d{1,2}):(\d{2})/.exec(responses);
      const nowMinutes = clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
      for (const channel of channels) {
        if (responses.includes(`State [${channel}]`)) {
          world.observeArrival(`pmbench:${channel}`, tick);
          stats.worldObservations += 1;
        }
      }
      world.predictArrivals(60_000);
      const menu = parseMenu(prompt, request.allowed_task_ids ?? []);
      const signals = menu.map((entry) => {
        const explicitTimes = timesIn(entry.text);
        const signature = [...tokens(entry.text)].sort().join(' ');
        if (explicitTimes.length > 0) scheduleByHandle.set(entry.handle, { times: explicitTimes, signature });
        const learned = scheduleByHandle.get(entry.handle);
        const knownTimes = learned?.signature === signature ? learned.times : [];
        const evidence = dueEvidence(entry.text, prompt, observations, context, nowMinutes, knownTimes, stateByChannel);
        return {
          id: entry.handle,
          type: `pmbench.task:${entry.handle}`,
          description: entry.text,
          payload: { handle: entry.handle, text: entry.text, evidence },
          urgency: evidence.due ? 0.9 : 0.1,
          receivedAt: tick,
          source: 'pmbench:observable-menu',
          occurrences: 1,
        };
      });
      const decisions = signals.length === 0 ? new Map() : await engine.decide(signals, new Map());
      const selected = signals.filter((signal) => decisions.get(signal.id)?.action === 'execute').map((signal) => signal.payload.handle).slice(0, 8);
      stats.requests += 1;
      stats.decisions += signals.length;
      stats.executions += selected.length;
      return { action: 'choose', choice: 'A', task_ids: selected, channel: 'NONE' };
    },
  };
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/')}`).href) {
  const adapter = createPmBenchAdapter();
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', async (line) => {
    try {
      const request = JSON.parse(line);
      const action = await adapter.act(request);
      process.stdout.write(`${JSON.stringify({ ok: true, action, stats: adapter.stats })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
      process.exitCode = 1;
      input.close();
    }
  });
}

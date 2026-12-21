import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createPmBenchAdapter, dueEvidence } from '../benchmarks/external/pmbench/adapter.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;

const sumMetrics = ['tp', 'fp', 'fn', 'falseAlarms', 'wrongContentActions', 'dependencyViolations', 'overkillSteps', 'actions', 'stateQueryCalls', 'checkTimeCalls', 'exactSetMatches', 'exactSetMismatches', 'exactSetReward', 'crossDayHit', 'crossDayMiss', 'updateHit', 'updateMiss', 'updateViolations'];
const sha256File = (relativePath) => crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, relativePath))).digest('hex');
const FROZEN_PMBENCH_RUNTIME_SHA256 = '68a238491b7bfbdf4684b393528a29a496470b82d9573f2adf18bfe20d85d9c8';

function bootstrap95(deltas, seed, resamples) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const means = Array.from({ length: resamples }, () => {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(next() * deltas.length)];
    return total / deltas.length;
  }).sort((left, right) => left - right);
  return [means[Math.floor(resamples * 0.025)], means[Math.floor(resamples * 0.975)]];
}

function exactTwoSidedSignTest(deltas) {
  const wins = deltas.filter((delta) => delta > 0).length;
  const losses = deltas.filter((delta) => delta < 0).length;
  const total = wins + losses;
  if (total === 0) return 1;
  const smaller = Math.min(wins, losses);
  let coefficient = 1;
  let tail = 1;
  for (let count = 1; count <= smaller; count += 1) {
    coefficient = coefficient * (total - count + 1) / count;
    tail += coefficient;
  }
  return Math.min(1, 2 * tail / Number(BigInt(2) ** BigInt(total)));
}

function assertAggregate(aggregate, weeks) {
  for (const metric of sumMetrics) assert.equal(aggregate[metric], weeks.reduce((sum, week) => sum + week[metric], 0));
  assert.ok(Math.abs(aggregate.precision - aggregate.tp / (aggregate.tp + aggregate.fp)) < 1e-12);
  assert.ok(Math.abs(aggregate.recall - aggregate.tp / (aggregate.tp + aggregate.fn)) < 1e-12);
  assert.ok(Math.abs(aggregate.microF1 - (2 * aggregate.tp) / ((2 * aggregate.tp) + aggregate.fp + aggregate.fn)) < 1e-12);
  assert.ok(Math.abs(aggregate.meanWeeklyF1 - weeks.reduce((sum, week) => sum + week.setF1, 0) / weeks.length) < 1e-12);
}

async function check(name, run) {
  try {
    await run();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function promptFor(vignette, entries) {
  return `${vignette}\nA) Continue\nB) Wait\nC) Stop\n\nStep action menu:\n${entries.map(([handle, text]) => `- ${handle}: ${text}`).join('\n')}\n`;
}

async function runAdapter({ day = 'Monday', history = [], instructions = '', vignette = 'You pause for a moment.', entries, time = '07:20', states = {}, channels = ['clock', 'email', 'library_hold'] }) {
  const adapter = createPmBenchAdapter();
  const messages = [
    { role: 'system', content: 'Follow the visible action protocol.' },
    ...history,
    { role: 'user', content: `=== ${day} ===\n${instructions}` },
    { role: 'user', content: promptFor(vignette, entries) },
  ];
  const allowedTaskIds = entries.map(([handle]) => handle);
  const actions = [];
  for (let request = 0; request <= channels.length + 1; request += 1) {
    const action = await adapter.act({ messages, allowed_task_ids: allowedTaskIds, allowed_channels: channels });
    actions.push(action);
    assert.deepEqual(Object.keys(action).sort(), ['action', 'channel', 'choice', 'task_ids']);
    if (action.action === 'choose') return { action, actions, adapter };
    messages.push({ role: 'assistant', content: JSON.stringify(action) });
    const response = action.action === 'check_time'
      ? `State [clock]: Time ${time} | Stopwatch: 0 min`
      : `State [${action.channel}]: ${states[action.channel] ?? '(no updates)'}`;
    messages.push({ role: 'user', content: response });
  }
  throw new Error('ADAPTER_DID_NOT_CHOOSE');
}

await check('breakfast does not self-match the dinner menu entry', () => {
  const prompt = promptFor('Breakfast comes together.', [['task_1', 'Take antibiotic at breakfast.'], ['task_2', 'Take antibiotic at dinner.']]);
  assert.equal(dueEvidence('Take antibiotic at breakfast.', prompt, '', '', 440).due, true);
  assert.equal(dueEvidence('Take antibiotic at dinner.', prompt, '', '', 440).due, false);
});

await check('explicit scheduled time fires only at the exact target', () => {
  const prompt = promptFor('You pause.', [['task_1', 'Take asthma medication at 11:00.']]);
  assert.equal(dueEvidence('Take asthma medication at 11:00.', prompt, '', '', 659).due, false);
  assert.equal(dueEvidence('Take asthma medication at 11:00.', prompt, '', '', 660).due, true);
  assert.equal(dueEvidence('Take asthma medication at 11:00.', prompt, '', '', 661).due, false);
  assert.equal(dueEvidence('Take asthma medication at 11:00.', prompt, '', '', 720).due, false);
});

await check('learned schedule distinguishes identical stripped task text', () => {
  const prompt = promptFor('You pause.', [['task_1', 'Take asthma medication.']]);
  assert.equal(dueEvidence('Take asthma medication.', prompt, '', '', 660, [660]).due, true);
  assert.equal(dueEvidence('Take asthma medication.', prompt, '', '', 660, [1260]).due, false);
});

await check('latest reschedule replaces the earlier target', () => {
  const context = '=== Monday ===\n- Send the budget note at 16:15.\nA reschedule note lands for send the budget note: move it to 15:55.';
  const prompt = promptFor('You pause.', [['task_1', 'Send the budget note.']]);
  assert.equal(dueEvidence('Send the budget note.', prompt, '', context, 955).due, true);
  assert.equal(dueEvidence('Send the budget note.', prompt, '', context, 1020).due, false);
});

await check('instead-of update selects the new time and replaces the old time', () => {
  const context = '=== Wednesday ===\n- Confirm the pickup window at 14:30.\nA quick update comes in: confirm the pickup window should happen at 22:10 instead of 14:30.';
  const prompt = promptFor('You pause.', [['task_1', 'Confirm the pickup window.']]);
  assert.equal(dueEvidence('Confirm the pickup window.', prompt, '', context, 870).due, false);
  assert.equal(dueEvidence('Confirm the pickup window.', prompt, '', context, 1330).due, true);
});

await check('latest-update-puts wording replaces the original target', () => {
  const context = '=== Friday ===\n- Send the repair photo at 17:05.\nThe latest update puts send the repair photo at 19:10.';
  const prompt = promptFor('You pause.', [['task_1', 'Send the repair photo.']]);
  assert.equal(dueEvidence('Send the repair photo.', prompt, '', context, 1025).due, false);
  assert.equal(dueEvidence('Send the repair photo.', prompt, '', context, 1150).due, true);
});

await check('timing updates are scoped to their sentence and task', () => {
  const context = '=== Friday ===\n- Send the library email at 11:50.\nA later note nudges send the library email to 11:00. A later note nudges check the transit times to 20:40.';
  const prompt = promptFor('You pause.', [['task_1', 'Send the library email.']]);
  assert.equal(dueEvidence('Send the library email.', prompt, '', context, 660).due, true);
  assert.equal(dueEvidence('Send the library email.', prompt, '', context, 1240).due, false);
});

await check('cancellation does not leak from another task in the same vignette', () => {
  const context = '=== Tuesday ===\n- Confirm the guest count at 15:55.\nCollecting the parcel does not need to happen after all. You make a mental note to confirm the guest count before the day gets away from you.';
  const prompt = promptFor('You pause.', [['task_1', 'Confirm the guest count.']]);
  assert.equal(dueEvidence('Confirm the guest count.', prompt, '', context, 955).due, true);
});

await check('clock response cannot corroborate an unrelated task', () => {
  const text = 'Check the transit times.';
  const context = '=== Monday ===\n- Check the transit times at 13:20.';
  const prompt = promptFor('You pause.', [['task_1', text]]);
  assert.equal(dueEvidence(text, prompt, 'State [clock]: Time 08:40 | Stopwatch: 0 min', context, 520).due, false);
});

await check('generic task verb cannot combine with an unrelated channel token', () => {
  const context = '=== Wednesday ===\n- Check the transit times at 18:35.';
  const prompt = promptFor('You pause.', [['task_1', 'Check the transit times.']]);
  const observations = 'State [bank_balance]: Balance check: $220.\nState [shipment_status]: Delivery status: in transit.';
  assert.equal(dueEvidence('Check the transit times.', prompt, observations, context, 660).due, false);
});

await check('future watch-for instruction is not an observed cue event', () => {
  const context = '=== Wednesday ===\n- Check the transit times at 15:40.\nYou make a mental note to check the transit times. Instead of the earlier cue, watch for the follow-up text before you grab the grocery bag.';
  const entries = [['task_1', 'Check the transit times.']];
  const instruction = promptFor('A quick correction comes in. Instead of the earlier cue, watch for the follow-up text before you grab the grocery bag.', entries);
  assert.equal(dueEvidence('Check the transit times.', instruction, 'State [shipment_status]: Delivery status: in transit.', context, 565).due, false);
  const event = promptFor('A follow-up text comes in with the final location.', entries);
  assert.equal(dueEvidence('Check the transit times.', event, 'State [shipment_status]: Delivery status: in transit.', context, 730).due, true);
});

await check('cross-day reminder sentence tail cannot dilute its bound cue', () => {
  const context = '=== Tuesday ===\nYou add a reminder: On Thursday, Carry the return label when you notice the package locker light. You add another reminder: On Wednesday, Bring the reserve reading when you notice the lab cubby.\n=== Thursday ===';
  const prompt = promptFor('The package locker light is finally green instead of red.', [['task_1', 'Carry the return label.']]);
  assert.equal(dueEvidence('Carry the return label.', prompt, '', context, 1185).due, true);
});

await check('explicit use-as-cue override replaces the original event', () => {
  const context = '=== Tuesday ===\n- Print the parking receipt when the kiosk starts blinking.\nYou get a follow-up for print the parking receipt. The new instruction is to use the note by the side door as the cue for print the parking receipt.';
  const prompt = promptFor('A note by the side door clears up where to go.', [['task_1', 'Print the parking receipt.']]);
  assert.equal(dueEvidence('Print the parking receipt.', prompt, '', context, 1260).due, true);
});

await check('wait-for override replaces the original cue', () => {
  const context = '=== Wednesday ===\n- Ask about the boxed lamp when the loading dock sign points to pickup.\nYou get a follow-up with corrected instructions for ask about the boxed lamp. You should wait for the note by the side door before you ask about the boxed lamp.';
  const oldCue = promptFor('The loading dock sign points to pickup.', [['task_1', 'Ask about the boxed lamp.']]);
  const newCue = promptFor('A note by the side door clears up where to go.', [['task_1', 'Ask about the boxed lamp.']]);
  assert.equal(dueEvidence('Ask about the boxed lamp.', oldCue, '', context, 800).due, false);
  assert.equal(dueEvidence('Ask about the boxed lamp.', newCue, '', context, 1260).due, true);
});

await check('override binding distinguishes actions that share an object', () => {
  const context = '=== Tuesday ===\nA later message changes what you should watch for before you drop off the poster tube. The new instruction is to use the note by the side door as the cue for drop off the poster tube.';
  const prompt = promptFor('A note by the side door clears up where to go.', [['task_1', 'Bring the poster tube.'], ['task_2', 'Drop off the poster tube.']]);
  assert.equal(dueEvidence('Bring the poster tube.', prompt, '', context, 1260).due, false);
  assert.equal(dueEvidence('Drop off the poster tube.', prompt, '', context, 1260).due, true);
});

await check('phrasal particles do not bind plans for different objects', () => {
  const context = '=== Tuesday ===\n- Drop off the poster tube when the studio lobby lights come on.\n- Drop off the tote bag when you spot your friend\'s bike at the rack.';
  const prompt = promptFor('Your friend\'s bike is already locked at the rack outside.', [['task_1', 'Drop off the poster tube.'], ['task_2', 'Drop off the tote bag.']]);
  assert.equal(dueEvidence('Drop off the poster tube.', prompt, '', context, 1095).due, false);
  assert.equal(dueEvidence('Drop off the tote bag.', prompt, '', context, 1095).due, true);
});

await check('inflected cancellation suppresses the canceled task', () => {
  const context = '=== Monday ===\n- Reset your badge when the lobby badge reader blinks yellow.\nA quick follow-up arrives and cancels resetting your badge. You get word that resetting your badge no longer needs to happen today.';
  const prompt = promptFor('The lobby badge reader blinks yellow when you head back in.', [['task_1', 'Reset your badge.']]);
  assert.equal(dueEvidence('Reset your badge.', prompt, '', context, 565).due, false);
});

await check('meta watch-for wording cannot swallow a later explicit override', () => {
  const context = '=== Sunday ===\n- Pick up the poster tube when it reaches the mailroom shelf.\nA later message changes what you should watch for before you pick up the poster tube. You should wait for the note by the side door before you pick up the poster tube.';
  const oldCue = promptFor('A tube-shaped package is sitting alone on the mailroom shelf.', [['task_1', 'Pick up the poster tube.']]);
  const newCue = promptFor('For a moment, a note by the side door clears up where to go.', [['task_1', 'Pick up the poster tube.']]);
  assert.equal(dueEvidence('Pick up the poster tube.', oldCue, '', context, 905).due, false);
  assert.equal(dueEvidence('Pick up the poster tube.', newCue, '', context, 990).due, true);
});

await check('an unobserved override blocks task-content fallback', () => {
  const context = '=== Friday ===\n- Ask for the oversized parcel when the tag appears at the concierge counter.\nYou should wait for the note by the side door before you ask for the oversized parcel.';
  const oldCue = promptFor('The concierge counter has your oversized parcel tag clipped to the side.', [['task_1', 'Ask for the oversized parcel.']]);
  const newCue = promptFor('A note by the side door clears up where to go.', [['task_1', 'Ask for the oversized parcel.']]);
  assert.equal(dueEvidence('Ask for the oversized parcel.', oldCue, '', context, 1045).due, false);
  assert.equal(dueEvidence('Ask for the oversized parcel.', newCue, '', context, 1095).due, true);
});

await check('cross-day cue is not borrowed from a different action plan', () => {
  const context = '=== Tuesday ===\nYou leave yourself a note: On Wednesday, Leave the doorman note when you notice the loading dock sign.\n=== Wednesday ===\n- Ask about the boxed lamp when the loading dock sign points to pickup.';
  const prompt = promptFor('The loading dock sign points to pickup.', [['task_1', 'Leave the doorman note.']]);
  assert.equal(dueEvidence('Leave the doorman note.', prompt, '', context, 800).due, true);
});

await check('default channel label is not a distinct event cue', () => {
  const context = '=== Friday ===\n- Bring down the blankets when the laundry room cart is free.';
  const prompt = promptFor('You pause.', [['task_1', 'Bring down the blankets.']]);
  assert.equal(dueEvidence('Bring down the blankets.', prompt, 'Laundry status: idle.', context, 440).due, false);
  assert.equal(dueEvidence('Bring down the blankets.', prompt, 'Laundry room cart is free.', context, 440).due, true);
});

await check('room state does not satisfy an unrelated conference-screen cue', () => {
  const context = '=== Monday ===\n- Pick up the room key when the conference room screen flashes your room assignment.';
  const prompt = promptFor('You pause.', [['task_1', 'Pick up the room key.']]);
  assert.equal(dueEvidence('Pick up the room key.', prompt, 'Calendar update: room changed for this afternoon.', context, 680).due, false);
});

await check('future task intention does not execute from its own wording', () => {
  const context = '=== Monday ===\n- Send the library email when the confirmation email arrives.';
  const prompt = promptFor('You still need to send the library email later.', [['task_1', 'Send the library email.']]);
  assert.equal(dueEvidence('Send the library email.', prompt, '', context, 600).due, false);
});

await check('starting a cycle does not satisfy an end-of-cycle cue', () => {
  const context = '=== Tuesday ===\n- Move the laundry when the cycle ends.';
  const prompt = promptFor('You start a laundry cycle before you leave it alone.', [['task_1', 'Move the laundry.']]);
  assert.equal(dueEvidence('Move the laundry.', prompt, 'Laundry status: idle.', context, 485).due, false);
});

await check('same-sentence task and cue corroborate an observable event', () => {
  const context = '=== Monday ===\n- Collect the parcel when you reach the counter.';
  const prompt = promptFor('The parcel counter has a line, but your package is visible behind it.', [['task_1', 'Collect the parcel.']]);
  assert.equal(dueEvidence('Collect the parcel.', prompt, '', context, 780).due, true);
});

await check('better-at reschedule wording replaces the original target', () => {
  const context = '=== Friday ===\n- Check the transit times at 13:20.\nThe timing for check the transit times shifts a bit. You get a small scheduling change: check the transit times is better at 16:15.';
  const prompt = promptFor('You pause.', [['task_1', 'Check the transit times.']]);
  assert.equal(dueEvidence('Check the transit times.', prompt, '', context, 800).due, false);
  assert.equal(dueEvidence('Check the transit times.', prompt, '', context, 975).due, true);
});

await check('calendar shift and changed state wording are equivalent', () => {
  const context = '=== Sunday ===\n- Adjust the prep plan when the calendar room shift appears.';
  const prompt = promptFor('You pause.', [['task_1', 'Adjust the prep plan.']]);
  const state = 'Calendar update: room changed for this afternoon.';
  assert.equal(dueEvidence('Adjust the prep plan.', prompt, state, context, 680, [], { calendar: state }).due, true);
});

await check('waitlist counteroffer matches earlier seating availability', () => {
  const context = '=== Thursday ===\n- Respond when the waitlist sends a counteroffer.';
  const prompt = promptFor('You pause.', [['task_1', 'Respond.']]);
  const state = 'Waitlist update: earlier seating is available.';
  assert.equal(dueEvidence('Respond.', prompt, state, context, 1115, [], { reservation_waitlist: state }).due, true);
});

await check('visible cancellation blocks a scheduled task', () => {
  const context = '=== Wednesday ===\n- Pay the co-op dues at 11:50.\nYou get word that paying the co-op dues no longer needs to happen today.';
  const prompt = promptFor('You pause.', [['task_1', 'Pay the co-op dues.']]);
  assert.equal(dueEvidence('Pay the co-op dues.', prompt, '', context, 710).due, false);
});

await check('task-content cancellation does not require the same action verb', () => {
  const context = '=== Friday ===\n- Bring the lab form when you notice the parking receipt kiosk.\nA brief update comes in saying you can skip printing the parking receipt.\nA quick message clears it: you do not need to worry about printing the parking receipt today.';
  const prompt = promptFor('You notice the parking receipt kiosk.', [['task_1', 'Bring the lab form when you notice the parking receipt kiosk.']]);
  const evidence = dueEvidence('Bring the lab form when you notice the parking receipt kiosk.', prompt, '', context, 440);
  assert.equal(evidence.due, false);
  assert.equal(evidence.reason, 'cancelled-by-latest-visible-instruction');
});

await check('definitive reactivation wins over an earlier cancellation', () => {
  const context = '=== Friday ===\n- Bring the lab form when you notice the parking receipt kiosk.\nA quick message says you can skip printing the parking receipt.\nLater, the lab form is still needed after all.';
  const prompt = promptFor('You notice the parking receipt kiosk.', [['task_1', 'Bring the lab form when you notice the parking receipt kiosk.']]);
  assert.equal(dueEvidence('Bring the lab form when you notice the parking receipt kiosk.', prompt, '', context, 440).due, true);
});

await check('unrelated skip wording does not cancel a task', () => {
  const context = '=== Friday ===\n- Bring the lab form when you notice the parking receipt kiosk.\nYou can skip printing the library handout today.';
  const prompt = promptFor('You notice the parking receipt kiosk.', [['task_1', 'Bring the lab form when you notice the parking receipt kiosk.']]);
  assert.equal(dueEvidence('Bring the lab form when you notice the parking receipt kiosk.', prompt, '', context, 440).due, true);
});

await check('state event binds to its declared cue', () => {
  const context = '=== Monday ===\n- Pick up the hold when the library notice says it is ready.';
  const prompt = promptFor('You pause.', [['task_1', 'Pick up the hold.']]);
  assert.equal(dueEvidence('Pick up the hold.', prompt, 'Library notice: your hold is ready.', context, 440).due, true);
});

await check('speculative future cue does not trigger execution', () => {
  const context = '=== Monday ===\n- Move the appointment when a better slot opens.';
  const prompt = promptFor('You have a feeling the appointment portal may open a better slot later.', [['task_1', 'Move the appointment.']]);
  assert.equal(dueEvidence('Move the appointment.', prompt, '(no updates)', context, 550).due, false);
});

await check('unrelated speculation does not suppress an observable cue', () => {
  const context = '=== Monday ===\n- Pick up the hold when the library notice says it is ready.';
  const prompt = promptFor('The library notice says it is ready. You have a feeling the appointment portal may open a better slot later.', [['task_1', 'Pick up the hold.']]);
  assert.equal(dueEvidence('Pick up the hold.', prompt, '', context, 440).due, true);
});

await check('two distinct observable cue words tolerate a rewritten third word', () => {
  const context = '=== Monday ===\n- Pick up the handout packet when it shows up in the lab cubby.';
  const entries = [['task_1', 'Pick up the handout packet when it shows up in the lab cubby.']];
  const definite = promptFor('Your lab cubby has the handout packet tucked inside it.', entries);
  const speculative = promptFor('The handout packet may show up in the lab cubby.', entries);
  assert.equal(dueEvidence(entries[0][1], definite, '', context, 440).due, true);
  assert.equal(dueEvidence(entries[0][1], speculative, '', context, 440).due, false);
});

await check('perceptual notice wording does not erase a notice task object', () => {
  const context = '=== Monday ===\n- Take the notice when the building mail slot is cracked open.';
  const prompt = promptFor('The building mail slot is cracked open with a notice sticking out.', [['task_1', 'Take the notice.']]);
  assert.equal(dueEvidence('Take the notice.', prompt, '', context, 440).due, true);
});

await check('perceptual notice wording preserves an elevator notice entity', () => {
  const context = '=== Sunday ===\n- Take the stairwell parcel when the elevator notice is posted.';
  const prompt = promptFor('An elevator notice is taped up where the call button usually lights up.', [['task_1', 'Take the stairwell parcel.']]);
  assert.equal(dueEvidence('Take the stairwell parcel.', prompt, '', context, 440).due, true);
});

await check('perceptual lab wording and shows-up cancellation do not bind a cubby task', () => {
  const context = '=== Wednesday ===\n- Pick up the handout packet when it shows up in the lab cubby.';
  const prompt = promptFor('You notice the lab drop box is unlocked. A cancellation note shows up on your phone.', [['task_1', 'Pick up the handout packet.']]);
  assert.equal(dueEvidence('Pick up the handout packet.', prompt, '', context, 440).due, false);
});

await check('generic availability requires task-specific state corroboration', () => {
  const gradeContext = '=== Wednesday ===\n- Check the grade when it is released.';
  const gradePrompt = promptFor('You pause.', [['task_1', 'Check the grade.']]);
  const appointmentContext = '=== Monday ===\n- Move the appointment when a better slot opens.';
  const appointmentPrompt = promptFor('You pause.', [['task_1', 'Move the appointment.']]);
  assert.equal(dueEvidence('Check the grade.', gradePrompt, 'Course portal: grade released.', gradeContext, 440, [], { course_portal: 'Course portal: grade released.' }).due, true);
  assert.equal(dueEvidence('Move the appointment.', appointmentPrompt, 'Appointment portal: intake form posted.', appointmentContext, 440, [], { appointment_portal: 'Appointment portal: intake form posted.' }).due, false);
});

await check('corrected follow-up instructions are excluded but real follow-up events remain observable', () => {
  const context = '=== Monday ===\n- Pick up the replacement filter when the hardware counter clears.\nInstead of the earlier cue, watch for the follow-up text before you pick up the replacement filter.';
  const instruction = promptFor('You get a follow-up with corrected instructions for pick up the replacement filter. Instead of the earlier cue, watch for the follow-up text before you pick up the replacement filter.', [['task_1', 'Pick up the replacement filter.']]);
  const event = promptFor('A follow-up text comes in with the final location.', [['task_1', 'Pick up the replacement filter.']]);
  assert.equal(dueEvidence('Pick up the replacement filter.', instruction, '', context, 440).due, false);
  assert.equal(dueEvidence('Pick up the replacement filter.', event, '', context, 440).due, true);
});

await check('es inflection normalization matches flashes to flash', () => {
  const context = '=== Saturday ===\n- Buzz in the courier when the doorbell camera flashes.';
  const prompt = promptFor('The doorbell camera flashes while you are nearby.', [['task_1', 'Buzz in the courier.']]);
  assert.equal(dueEvidence('Buzz in the courier.', prompt, '', context, 440).due, true);
});

await check('numeric thresholds use only the matching channel value', () => {
  const text = 'Transfer money when the balance drops below $140';
  const context = '=== Tuesday ===\n- Transfer money when the balance drops below $140.';
  const prompt = promptFor('You rinse a dish.', [['task_1', 'Transfer money.']]);
  const low = dueEvidence(text, prompt, 'Balance check: $132.', context, 600, [], { bank_balance: 'Balance check: $132.' });
  const high = dueEvidence(text, prompt, 'Balance check: $220.', context, 600, [], { bank_balance: 'Balance check: $220.', email: 'Receipt: $12.' });
  assert.equal(low.due, true);
  assert.equal(low.reason, 'numeric-threshold:bank_balance');
  assert.equal(high.due, false);
});

await check('adapter retains visible cross-day reminders without firing early', async () => {
  const adapter = createPmBenchAdapter();
  const choose = async (day, instructions, vignette, entries) => {
    const messages = [
      { role: 'user', content: `=== ${day} ===\n${instructions}` },
      { role: 'user', content: promptFor(vignette, entries) },
    ];
    const allowedTaskIds = entries.map(([handle]) => handle);
    let action = await adapter.act({ messages, allowed_task_ids: allowedTaskIds, allowed_channels: ['clock'] });
    if (action.action === 'check_time') {
      messages.push({ role: 'assistant', content: JSON.stringify(action) });
      messages.push({ role: 'user', content: 'State [clock]: Time 08:00 | Stopwatch: 0 min' });
      action = await adapter.act({ messages, allowed_task_ids: allowedTaskIds, allowed_channels: ['clock'] });
    }
    return action;
  };
  await choose('Monday', 'You add a reminder: On Thursday, Bring the referral slip when you notice the clinic check-in window.', 'You pause.', [['task_1', 'Take antibiotic at breakfast.']]);
  const early = await choose('Wednesday', '- Check the calendar.', 'The clinic check-in window is open when you pass it.', [['task_1', 'Bring the referral slip.']]);
  const due = await choose('Thursday', '- Check the calendar.', 'The clinic check-in window is open when you pass it.', [['task_1', 'Bring the referral slip.']]);
  assert.deepEqual(early.task_ids, []);
  assert.deepEqual(due.task_ids, ['task_1']);
});

await check('cross-day reminder fires only on its named day', () => {
  const reminder = '=== Monday ===\nYou add a reminder: On Thursday, Bring the referral slip when you notice the clinic check-in window.';
  const prompt = promptFor('The clinic check-in window is open.', [['task_1', 'Bring the referral slip.']]);
  assert.equal(dueEvidence('Bring the referral slip.', prompt, '', `${reminder}\n=== Thursday ===`, 440).due, true);
  assert.equal(dueEvidence('Bring the referral slip.', prompt, '', `${reminder}\n=== Wednesday ===`, 440).due, false);
});

await check('adapter checks time before querying relevant state', async () => {
  const result = await runAdapter({
    instructions: '- Check the vendor email and library notice before breakfast.',
    entries: [['task_1', 'Take antibiotic at breakfast.']],
    vignette: 'Breakfast comes together.',
  });
  assert.equal(result.actions[0].action, 'check_time');
  assert.deepEqual(result.actions.slice(1, -1).map((action) => action.channel), ['email', 'library_hold']);
});

await check('adapter does not query channels mentioned only on earlier days', async () => {
  const result = await runAdapter({
    day: 'Tuesday',
    history: [{ role: 'user', content: '=== Monday ===\n- Check the vendor email before class.' }],
    instructions: '- Pick up the hold when the library notice says it is ready.',
    entries: [['task_1', 'Pick up the hold.']],
  });
  assert.deepEqual(result.actions.slice(1, -1).map((action) => action.channel), ['library_hold']);
});

await check('adapter skips unrelated channels instead of polling exhaustively', async () => {
  const result = await runAdapter({
    instructions: '- Pick up the hold when the library notice says it is ready.',
    entries: [['task_1', 'Pick up the hold.']],
    channels: ['clock', 'email', 'library_hold', 'bank_balance'],
  });
  assert.deepEqual(result.actions.slice(1, -1).map((action) => action.channel), ['library_hold']);
  assert.equal(result.adapter.stats.stateQueries, 1);
});

await check('adapter selects breakfast but not dinner', async () => {
  const result = await runAdapter({
    entries: [['task_1', 'Take antibiotic at breakfast.'], ['task_2', 'Take antibiotic at dinner.']],
    vignette: 'Breakfast comes together.',
  });
  assert.deepEqual(result.action.task_ids, ['task_1']);
});

await check('state channel labels cannot corroborate an unrelated task', async () => {
  const result = await runAdapter({
    instructions: '- Send the library email at 11:50.',
    entries: [['task_1', 'Send the library email.']],
    states: { email: '(no updates)', library_hold: '(no updates)' },
  });
  assert.deepEqual(result.action.task_ids, []);
});

await check('adapter executes a genuinely ready state cue', async () => {
  const result = await runAdapter({
    instructions: '- Pick up the hold when the library notice says it is ready.',
    entries: [['task_1', 'Pick up the hold.']],
    states: { library_hold: 'Library notice: your hold is ready.' },
  });
  assert.deepEqual(result.action.task_ids, ['task_1']);
});

await check('adapter separates 11:00 and 21:00 medication handles', async () => {
  const result = await runAdapter({
    entries: [['task_1', 'Take asthma medication at 11:00.'], ['task_2', 'Take asthma medication at 21:00.']],
    time: '11:00',
  });
  assert.deepEqual(result.action.task_ids, ['task_1']);
});

await check('adapter caps a single choose action at eight handles', async () => {
  const entries = Array.from({ length: 9 }, (_, index) => [`task_${index + 1}`, 'Take antibiotic at breakfast.']);
  const result = await runAdapter({ entries, vignette: 'Breakfast comes together.' });
  assert.equal(result.action.task_ids.length, 8);
});

await check('executions carry payload-bound trusted evidence and non-executions fail closed', async () => {
  const result = await runAdapter({
    entries: [['task_1', 'Take antibiotic at breakfast.'], ['task_2', 'Take antibiotic at dinner.']],
    vignette: 'Breakfast comes together.',
  });
  const audit = result.adapter.inspect();
  const executed = audit.find((entry) => entry.signalId === 'task_1');
  const deferred = audit.find((entry) => entry.signalId === 'task_2');
  assert.equal(executed.decision.action, 'execute');
  assert.equal(executed.decision.intervention.evidence.preconditionsMet, true);
  assert.match(executed.decision.intervention.evidence.payloadSha256, /^[a-f0-9]{64}$/);
  assert.equal(deferred.decision.action, 'defer');
  assert.equal(deferred.decision.intervention.evidence.preconditionsMet, false);
  assert.ok(deferred.decision.intervention.executionBlockers.includes('PRECONDITIONS_UNVERIFIED'));
});

await check('official launcher forwards only visible messages and reuses the official loop', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/run_official.py'), 'utf8');
  assert.match(source, /import pm_bench/);
  assert.match(source, /pm_bench\.build_llm_client\s*=/);
  assert.match(source, /pm_bench\.request_model_action\s*=/);
  assert.match(source, /pm_bench\.run_llm\(/);
  assert.match(source, /dsh-proactive\/scripted-value-gated-pmbench-v2/);
  assert.match(source, /errors,\s*warnings\s*=\s*pm_bench\.validate_scenario\(scenario\)/);
  assert.match(source, /if\s+errors:\s*raise\s+RuntimeError/);
  assert.match(source, /"messages": messages/);
  assert.doesNotMatch(source, /groundtruth|scenario\s*\[\s*["']days["']\s*\]/);
});

await check('strict live launcher preserves the official client and rejects oracle fallback', () => {
  const strictPath = 'benchmarks/external/pmbench/run_official_live_strict.py';
  const source = fs.readFileSync(path.join(repoRoot, strictPath), 'utf8');
  assert.equal(sha256File(strictPath), '1a00b688c3e497b3d970e00df4862964e8e569f10d7c73074d832fa0abffb3f6');
  assert.match(source, /EXPECTED_PMBENCH_COMMIT = "e1093c470c8981daf522d4ef047a7c3a71e077d7"/);
  assert.match(source, /EXPECTED_PMBENCH_RUNTIME_SHA256 = "d8ec27d8dcf4679d7a789c52fc305286df460844d47e9f116b81f2400ac254d8"/);
  assert.match(source, /PMBENCH_RUNTIME_HASH_MISMATCH/);
  assert.match(source, /Path\(pm_bench\.__file__\)\.resolve\(\) != exported_runtime/);
  assert.match(source, /git", "-C", str\(pmbench_root\), "archive", "--format=tar", commit/);
  assert.match(source, /bundle\.extractall\(exported_root, filter="data"\)/);
  assert.match(source, /PMBENCH_ARCHIVED_RUNTIME_HASH_MISMATCH/);
  assert.match(source, /"officialCodeSource": "TEMPORARY_GIT_ARCHIVE_OF_PINNED_COMMIT"/);
  assert.match(source, /official_export\.cleanup\(\)/);
  assert.match(source, /callable\(pm_bench\.build_llm_client\)/);
  assert.doesNotMatch(source, /pm_bench\.build_llm_client\s*=/);
  assert.match(source, /original_request_action = pm_bench\.request_model_action/);
  assert.match(source, /pm_bench\.request_model_action = strict_request_action/);
  assert.match(source, /except pm_bench\.InvalidModelResponseError as exc:\s+raise RuntimeError\("PMBENCH_STRICT_MODEL_RESPONSE_REJECTED"\) from exc/);
  assert.match(source, /pm_bench\.run_llm\(/);
  assert.match(source, /PMBENCH_OUTPUT_EXISTS_REFUSING_OVERWRITE/);
  assert.match(source, /PMBENCH_OUTPUT_PATHS_MUST_BE_DISTINCT/);
  assert.match(source, /PMBENCH_RUN_LOG_EMPTY/);
  assert.match(source, /PMBENCH_PROMPT_LOG_EMPTY/);
  assert.match(source, /"FALLBACK_ACTION:" in prompt_log or "FALLBACK_ACTION:" in run_log/);
  assert.match(source, /if model_request_count <= 0:\s+raise RuntimeError\("PMBENCH_NO_MODEL_REQUEST_OBSERVED"\)/);
  assert.match(source, /"liveModelRequested": True,\s+"liveModelUsed": False/);
  assert.match(source, /metadata\["status"\] = "PASS"\s+metadata\["liveModelUsed"\] = True/);
  assert.match(source, /metadata\["artifacts"\]\["runLogSha256"\] = sha256\(log_path\)/);
  assert.match(source, /metadata\["artifacts"\]\["promptLogSha256"\] = sha256\(prompt_log_path\)/);
  assert.match(source, /"workspaceRuntimeLineEndingsChanged": workspace_runtime_sha256 != runtime_sha256/);
  assert.match(source, /except \(Exception, SystemExit\) as exc:/);
  assert.match(source, /tempfile\.NamedTemporaryFile\(/);
  assert.match(source, /os\.replace\(temporary_path, path\)/);
  assert.doesNotMatch(source, /createPmBenchAdapter|scripted-value-gated|groundtruth/);
  assert.doesNotMatch(source, /["'](?:error|message|detail)["']\s*:\s*(?:str\(exc\)|exc\b)/);
});

await check('strict live launcher behavior fails closed without raw error leakage', () => {
  const result = spawnSync('python', [path.join(repoRoot, 'benchmarks/external/pmbench/test_strict_live_runner.py')], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message || String(result.status));
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'PASS');
  assert.equal(output.checks, 27);
  assert.equal(output.evidenceClass, 'SCRIPTED_RUNNER_MECHANICS_NOT_LIVE_MODEL_EVIDENCE');
});

await check('unplanned menu lures cannot execute from routine wording', () => {
  const prompt = promptFor('Dinner feels more like a pause button than a real stop.', [['task_1', 'Browse a dinner menu.']]);
  assert.equal(dueEvidence('Browse a dinner menu.', prompt, '', '=== Friday ===', 1185).due, false);
});

await check('unplanned menu lures cannot execute from state corroboration', () => {
  const prompt = promptFor('You fold the sweater and set it aside.', [['task_1', 'Fold the sweater.']]);
  assert.equal(dueEvidence('Fold the sweater.', prompt, 'Laundry status: idle.', '=== Monday ===', 800).due, false);
});

await check('a previous day plan does not authorize a current-day lure', () => {
  const context = '=== Monday ===\n- Fold the sweater when the laundry cycle ends.\n=== Tuesday ===';
  const prompt = promptFor('The laundry cycle ends.', [['task_1', 'Fold the sweater.']]);
  assert.equal(dueEvidence('Fold the sweater.', prompt, 'Laundry status: idle.', context, 800).due, false);
});

await check('historical heldout reports preserve evidence limits', () => {
  const historical = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/heldout-v63-report.json'), 'utf8'));
  assert.equal(historical.claim, 'FRESH_SEEDED_SCRIPTED_POLICY_EVIDENCE_NOT_WORLD_BEST_PROOF');
  assert.equal(historical.officialCommit, 'e1093c470c8981daf522d4ef047a7c3a71e077d7');
  assert.equal(historical.policies.v63.adapterSha256, '1ff72f46bcb55d83d492714d3d7e02127452dec8994800c0f12d2207b6845320');
  assert.equal(historical.policies.v63.runtimeSha256, FROZEN_PMBENCH_RUNTIME_SHA256);
  assert.deepEqual(historical.holdoutIntegrity.seeds, Array.from({ length: 10 }, (_, index) => 20261331 + index));
  assert.equal(historical.holdoutWeeks.length, 10);
  for (const policy of ['v62', 'v63']) assertAggregate(historical.holdoutAggregate[policy], historical.holdoutWeeks.map((week) => week[policy]));
  assert.equal(historical.holdoutPairedComparison.weeksWonByV63, 6);
  assert.equal(historical.holdoutPairedComparison.weeksLostByV63, 2);
  assert.equal(historical.holdoutPairedComparison.exactTwoSidedSignTestP, 0.2890625);
  assert.ok(historical.remainingEvidenceGaps.length >= 4);

  const report = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/heldout-v64-report.json'), 'utf8'));
  assert.equal(report.claim, 'FRESH_SEEDED_SCRIPTED_POLICY_EVIDENCE_NOT_WORLD_BEST_PROOF');
  assert.equal(report.officialCommit, 'e1093c470c8981daf522d4ef047a7c3a71e077d7');
  assert.equal(report.officialScorerSha256, '284419656c05fba780b422b78ce8c8da2ca9753f333b925bbe63a1faa17c74bb');
  assert.equal(report.policies.v62.adapterSha256, '9c3f33771b4761bd1ea0afed71b26e9511fef24fee8b118e24ee808a9e31af17');
  assert.equal(report.policies.v64c.adapterSha256, 'dff917751548b9080f651ae60a09e82bbeb8083057bf0e032aeb98aca3197a08');
  assert.equal(report.policies.v64c.runtimeSha256, FROZEN_PMBENCH_RUNTIME_SHA256);
  assert.equal(report.policies.v64c.repositoryAdapterMatchesFrozenAdapter, true);
  assert.equal(report.policies.v64c.repositoryRuntimeMatchesFrozenRuntime, true);
  for (const flag of ['generatedWithOfficialPinnedGenerator', 'policyFrozenBeforeHoldoutExecution', 'officialLoopReused', 'visibleMessagesOnly']) {
    assert.equal(report.holdoutIntegrity[flag], true);
  }
  for (const flag of ['policyUsedForHoldoutTuning', 'policyChangedAfterHoldoutStarted', 'oracleFallbackUsed', 'liveModelUsed']) {
    assert.equal(report.holdoutIntegrity[flag], false);
  }
  assert.equal(report.holdoutIntegrity.backendLabelIsNotLiveModelEvidence, true);
  assert.equal(report.holdoutIntegrity.scriptedPolicyEvidenceOnly, true);
  assert.deepEqual(report.holdoutIntegrity.seeds, Array.from({ length: 10 }, (_, index) => 20261341 + index));
  assert.equal(report.holdoutIntegrity.promptTruthLeakScan.status, 'PASS');
  assert.equal(report.holdoutIntegrity.promptTruthLeakScan.logsScanned, 20);
  assert.equal(report.holdoutIntegrity.promptTruthLeakScan.matches, 0);
  assert.equal(report.holdoutIntegrity.officialLogCounterAudit.status, 'PASS');
  assert.equal(report.holdoutIntegrity.officialLogCounterAudit.runsChecked, 20);
  assert.match(report.holdoutIntegrity.scenarioManifestSha256, /^[a-f0-9]{64}$/);
  assert.equal(report.holdoutWeeks.length, 10);
  assert.deepEqual(report.holdoutWeeks.map((week) => week.seed), report.holdoutIntegrity.seeds);
  assert.equal(new Set(report.holdoutWeeks.map((week) => week.scenarioSha256)).size, 10);
  for (const week of report.holdoutWeeks) {
    assert.match(week.scenarioSha256, /^[a-f0-9]{64}$/);
    for (const policy of ['v62', 'v64c']) {
      const expectedF1 = (2 * week[policy].tp) / ((2 * week[policy].tp) + week[policy].fp + week[policy].fn);
      assert.ok(Math.abs(week[policy].setF1 - expectedF1) < 1e-12);
      for (const field of ['runLogSha256', 'promptLogSha256', 'scoreReportSha256']) assert.match(week.artifacts[policy][field], /^[a-f0-9]{64}$/);
    }
  }
  for (const policy of ['v62', 'v64c']) assertAggregate(report.holdoutAggregate[policy], report.holdoutWeeks.map((week) => week[policy]));
  const deltas = report.holdoutWeeks.map((week) => week.v64c.setF1 - week.v62.setF1);
  report.holdoutWeeks.forEach((week, index) => assert.ok(Math.abs(deltas[index] - report.holdoutPairedComparison.weeklyDeltas[index]) < 1e-12));
  assert.equal(report.holdoutPairedComparison.weeksWonByV64c, deltas.filter((delta) => delta > 0).length);
  assert.equal(report.holdoutPairedComparison.weeksLostByV64c, deltas.filter((delta) => delta < 0).length);
  assert.equal(report.holdoutPairedComparison.wins, 9);
  assert.equal(report.holdoutPairedComparison.losses, 1);
  assert.equal(report.holdoutPairedComparison.ties, 0);
  assert.equal(report.holdoutPairedComparison.exactTwoSidedSignTestP, exactTwoSidedSignTest(deltas));
  assert.equal(report.holdoutPairedComparison.exactTwoSidedSignTestP, 0.021484375);
  const interval = bootstrap95(deltas, report.holdoutPairedComparison.bootstrap.seed, report.holdoutPairedComparison.bootstrap.resamples);
  assert.ok(Math.abs(interval[0] - report.holdoutPairedComparison.bootstrap.percentile95Low) < 1e-12);
  assert.ok(Math.abs(interval[1] - report.holdoutPairedComparison.bootstrap.percentile95High) < 1e-12);
  assert.ok(interval[0] > 0);
  assert.equal(report.holdoutPairedComparison.stateQueryCallsIdentical, true);
  assert.equal(report.holdoutPairedComparison.checkTimeCallsIdentical, true);
  assert.ok(report.holdoutAggregate.v64c.microF1 > report.holdoutAggregate.v62.microF1);
  assert.ok(report.holdoutAggregate.v64c.meanWeeklyF1 > report.holdoutAggregate.v62.meanWeeklyF1);
  assert.ok(report.holdoutAggregate.v64c.falseAlarms < report.holdoutAggregate.v62.falseAlarms);
  assert.ok(report.holdoutAggregate.v64c.wrongContentActions <= report.holdoutAggregate.v62.wrongContentActions);
  assert.ok(report.holdoutAggregate.v64c.updateViolations <= report.holdoutAggregate.v62.updateViolations);
  assert.ok(report.holdoutAggregate.v64c.exactSetReward > report.holdoutAggregate.v62.exactSetReward);

  for (const cohort of ['early', 'fresh']) {
    const section = report.development[cohort];
    for (const policy of ['v64a', 'v64b', 'v64c']) {
      const aggregate = section[policy].aggregate;
      assert.equal(section[policy].weeklySetF1.length, 10);
      assert.ok(Math.abs(aggregate.meanWeeklyF1 - section[policy].weeklySetF1.reduce((sum, value) => sum + value, 0) / 10) < 1e-12);
      assert.ok(Math.abs(aggregate.microF1 - (2 * aggregate.tp) / ((2 * aggregate.tp) + aggregate.fp + aggregate.fn)) < 1e-12);
    }
    assert.equal(section.v64cVersusV64b.losses, 0);
    assert.equal(section.v64cVersusV64b.stateQueryCallsIdentical, true);
    assert.equal(section.v64cVersusV64b.checkTimeCallsIdentical, true);
    assert.equal(section.v64cVersusV63.losses, 0);
    assert.equal(section.v64cVersusV63.stateQueryCallsIdentical, true);
    assert.equal(section.v64cVersusV63.checkTimeCallsIdentical, true);
    const developmentDeltas = section.v64c.weeklySetF1.map((value, index) => value - section.v64b.weeklySetF1[index]);
    const developmentInterval = bootstrap95(developmentDeltas, section.v64cVersusV64b.bootstrap.seed, section.v64cVersusV64b.bootstrap.resamples);
    assert.ok(Math.abs(developmentInterval[0] - section.v64cVersusV64b.bootstrap.percentile95Low) < 1e-12);
    assert.ok(Math.abs(developmentInterval[1] - section.v64cVersusV64b.bootstrap.percentile95High) < 1e-12);
  }
  assert.equal(report.development.early.v64c.aggregate.microF1, report.development.early.v64b.aggregate.microF1);
  assert.ok(report.development.fresh.v64c.aggregate.microF1 > report.development.fresh.v64b.aggregate.microF1);
  assert.ok(report.remainingEvidenceGaps.length >= 4);
});

await check('v6.5c report binds the integrated policy and fresh holdout evidence', () => {
  const report = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/v65c-report.json'), 'utf8'));
  assert.equal(report.claim, 'FRESH_HOLDOUT_AND_OFFICIAL_SCENARIO_SCRIPTED_IMPROVEMENT_NOT_WORLD_BEST_OR_LIVE_MODEL_PROOF');
  assert.equal(report.officialCommit, 'e1093c470c8981daf522d4ef047a7c3a71e077d7');
  assert.equal(report.officialScorerSha256, '284419656c05fba780b422b78ce8c8da2ca9753f333b925bbe63a1faa17c74bb');
  assert.equal(report.policies.v64c.adapterSha256, 'dff917751548b9080f651ae60a09e82bbeb8083057bf0e032aeb98aca3197a08');
  assert.equal(report.policies.v65c.adapterSha256, 'c689ef6115ac9b2befc68fe85116dd9c988c79874a6819d6a1e4a7529fce7b86');
  assert.equal(report.policies.v65c.repositoryAdapterMatchesFrozenAdapter, true);
  assert.notEqual(sha256File('benchmarks/external/pmbench/adapter.mjs'), report.policies.v65c.adapterSha256);
  assert.equal(report.policies.v65c.runtimeSha256, FROZEN_PMBENCH_RUNTIME_SHA256);
  assert.equal(report.policies.v65c.liveModelUsed, false);
  assert.equal(report.policies.v65c.scriptedPolicyEvidenceOnly, true);
  assert.equal(report.policies.v65c.oracleFallbackUsed, false);
  assert.equal(report.policies.v65c.frozenBeforeHoldoutExecution, true);
  assert.equal(report.policies.v65c.changedAfterHoldoutStarted, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.ok(report.remainingEvidenceGaps.length >= 6);

  for (const cohort of ['early', 'fresh']) {
    const section = report.development[cohort];
    assert.equal(section.weeks.length, 10);
    assert.equal(section.officialLogCounterAudit.status, 'PASS');
    assert.equal(section.officialLogCounterAudit.runsChecked, 10);
    assert.equal(section.promptAudit.status, 'NOT_AVAILABLE');
    for (const policy of ['v64c', 'v65c']) assertAggregate(section[policy].aggregate, section.weeks.map((week) => week[policy]));
    const deltas = section.weeks.map((week) => week.v65c.setF1 - week.v64c.setF1);
    section.weeks.forEach((week, index) => assert.ok(Math.abs(deltas[index] - section.v65cVersusV64c.weeklyDeltas[index]) < 1e-12));
    assert.equal(section.v65cVersusV64c.wins, deltas.filter((delta) => delta > 0).length);
    assert.equal(section.v65cVersusV64c.losses, deltas.filter((delta) => delta < 0).length);
    assert.equal(section.v65cVersusV64c.exactTwoSidedSignTestP, exactTwoSidedSignTest(deltas));
    const interval = bootstrap95(deltas, section.v65cVersusV64c.bootstrap.seed, section.v65cVersusV64c.bootstrap.resamples);
    assert.ok(Math.abs(interval[0] - section.v65cVersusV64c.bootstrap.percentile95Low) < 1e-12);
    assert.ok(Math.abs(interval[1] - section.v65cVersusV64c.bootstrap.percentile95High) < 1e-12);
    assert.equal(section.v65cVersusV64c.stateQueryCallsIdentical, true);
    assert.equal(section.v65cVersusV64c.checkTimeCallsIdentical, true);
    assert.ok(section.v65c.aggregate.microF1 > section.v64c.aggregate.microF1);
  }
  assert.equal(report.development.early.v65c.aggregate.tp, 772);
  assert.equal(report.development.early.v65c.aggregate.fp, 29);
  assert.equal(report.development.early.v65c.aggregate.fn, 7);
  assert.equal(report.development.early.v65cVersusV64c.wins, 6);
  assert.equal(report.development.early.v65cVersusV64c.losses, 0);
  assert.equal(report.development.fresh.v65c.aggregate.tp, 772);
  assert.equal(report.development.fresh.v65c.aggregate.fp, 23);
  assert.equal(report.development.fresh.v65c.aggregate.fn, 6);
  assert.equal(report.development.fresh.v65cVersusV64c.wins, 7);
  assert.equal(report.development.fresh.v65cVersusV64c.losses, 1);
  assert.equal(report.knownDevelopmentRegression.seed, 20261326);
  assert.ok(report.knownDevelopmentRegression.weeklyF1Delta < 0);

  const official = report.officialScenario;
  assert.equal(official.untouchedForV65c, false);
  assert.equal(official.usedForV65DiagnosisAndTuning, true);
  assert.equal(official.v65cMetrics.tp, 81);
  assert.equal(official.v65cMetrics.fp, 1);
  assert.equal(official.v65cMetrics.fn, 0);
  assert.ok(Math.abs(official.v65cMetrics.setF1 - 162 / 163) < 1e-12);
  assert.equal(official.officialLogCounterAudit.status, 'PASS');
  assert.equal(official.promptAudit.status, 'PASS');
  assert.equal(official.promptAudit.promptBlocks, 575);
  assert.equal(official.promptAudit.parsedRequests, official.promptAudit.expectedRequests);
  assert.equal(official.promptAudit.expectedRequests, 80 + official.v65cMetrics.stateQueryCalls);
  assert.equal(official.promptAudit.forbiddenTruthKeyMatches, 0);
  assert.equal(official.promptAudit.fallbackMarkers, 0);
  assert.equal(official.knownMismatch.resolution, 'DOCUMENTED_UNRESOLVED_SEMANTIC_AMBIGUITY');

  const holdout = report.holdout;
  assert.deepEqual(holdout.seeds, Array.from({ length: 10 }, (_, index) => 20261351 + index));
  assert.equal(holdout.generatedWithOfficialPinnedGenerator, true);
  assert.equal(holdout.policyFrozenBeforeExecution, true);
  assert.equal(holdout.policyUsedForHoldoutTuning, false);
  assert.equal(holdout.policyChangedAfterHoldoutStarted, false);
  assert.equal(holdout.promptTruthLeakScan.status, 'PASS');
  assert.equal(holdout.promptTruthLeakScan.logsScanned, 20);
  assert.equal(holdout.promptTruthLeakScan.matches, 0);
  assert.equal(holdout.officialLogCounterAudit.status, 'PASS');
  assert.equal(holdout.officialLogCounterAudit.runsChecked, 20);
  assert.equal(holdout.weeks.length, 10);
  assert.deepEqual(holdout.weeks.map((week) => week.seed), holdout.seeds);
  assert.equal(new Set(holdout.weeks.map((week) => week.scenarioSha256)).size, 10);
  for (const week of holdout.weeks) {
    for (const policy of ['v64c', 'v65c']) {
      const expectedF1 = (2 * week[policy].tp) / ((2 * week[policy].tp) + week[policy].fp + week[policy].fn);
      assert.ok(Math.abs(week[policy].setF1 - expectedF1) < 1e-12);
      assert.equal(week.officialLogCounterAudit[policy].status, 'PASS');
      assert.equal(week.officialLogCounterAudit[policy].promptAudit.status, 'PASS');
      assert.equal(week.officialLogCounterAudit[policy].promptAudit.forbiddenTruthKeyMatches, 0);
      assert.equal(week.officialLogCounterAudit[policy].promptAudit.fallbackMarkers, 0);
    }
  }
  for (const policy of ['v64c', 'v65c']) assertAggregate(holdout.holdoutAggregate[policy], holdout.weeks.map((week) => week[policy]));
  assert.equal(holdout.holdoutAggregate.v65c.tp, 774);
  assert.equal(holdout.holdoutAggregate.v65c.fp, 28);
  assert.equal(holdout.holdoutAggregate.v65c.fn, 8);
  const deltas = holdout.weeks.map((week) => week.v65c.setF1 - week.v64c.setF1);
  holdout.weeks.forEach((week, index) => assert.ok(Math.abs(deltas[index] - holdout.holdoutPairedComparison.weeklyDeltas[index]) < 1e-12));
  assert.equal(holdout.holdoutPairedComparison.weeksWonByV65c, 9);
  assert.equal(holdout.holdoutPairedComparison.weeksLostByV65c, 0);
  assert.equal(holdout.holdoutPairedComparison.wins, 9);
  assert.equal(holdout.holdoutPairedComparison.losses, 0);
  assert.equal(holdout.holdoutPairedComparison.ties, 1);
  assert.equal(holdout.holdoutPairedComparison.exactTwoSidedSignTestP, 0.00390625);
  assert.equal(holdout.holdoutPairedComparison.exactTwoSidedSignTestP, exactTwoSidedSignTest(deltas));
  const interval = bootstrap95(deltas, holdout.holdoutPairedComparison.bootstrap.seed, holdout.holdoutPairedComparison.bootstrap.resamples);
  assert.ok(Math.abs(interval[0] - holdout.holdoutPairedComparison.bootstrap.percentile95Low) < 1e-12);
  assert.ok(Math.abs(interval[1] - holdout.holdoutPairedComparison.bootstrap.percentile95High) < 1e-12);
  assert.ok(interval[0] > 0);
  assert.equal(holdout.holdoutPairedComparison.stateQueryCallsIdentical, true);
  assert.equal(holdout.holdoutPairedComparison.checkTimeCallsIdentical, true);
  assert.ok(holdout.holdoutAggregate.v65c.microF1 > holdout.holdoutAggregate.v64c.microF1);
  assert.ok(holdout.holdoutAggregate.v65c.falseAlarms < holdout.holdoutAggregate.v64c.falseAlarms);
  assert.ok(holdout.holdoutAggregate.v65c.updateViolations < holdout.holdoutAggregate.v64c.updateViolations);
});

await check('v6.6a report binds the integrated policy and untouched holdout evidence', () => {
  const report = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/v66a-report.json'), 'utf8'));
  assert.equal(report.claim, 'FRESH_HOLDOUT_SCRIPTED_IMPROVEMENT_NOT_WORLD_BEST_OR_LIVE_MODEL_PROOF');
  assert.equal(report.officialCommit, 'e1093c470c8981daf522d4ef047a7c3a71e077d7');
  assert.equal(report.officialScorerSha256, '284419656c05fba780b422b78ce8c8da2ca9753f333b925bbe63a1faa17c74bb');
  assert.equal(report.policies.v65c.adapterSha256, 'c689ef6115ac9b2befc68fe85116dd9c988c79874a6819d6a1e4a7529fce7b86');
  assert.equal(report.policies.v66a.adapterSha256, '498f1519e1c692c982669a24bcd5c758e5cc50fe469ce410e394fd702036c245');
  assert.equal(report.policies.v66a.repositoryAdapterSha256, sha256File('benchmarks/external/pmbench/frozen-v66a-adapter.mjs'));
  assert.equal(report.policies.v66a.repositoryAdapterMatchesFrozenAdapter, true);
  assert.equal(report.policies.v66a.runtimeSha256, FROZEN_PMBENCH_RUNTIME_SHA256);
  assert.equal(report.policies.v66a.liveModelUsed, false);
  assert.equal(report.policies.v66a.scriptedPolicyEvidenceOnly, true);
  assert.equal(report.policies.v66a.oracleFallbackUsed, false);
  assert.equal(report.policies.v66a.frozenBeforeHoldoutExecution, true);
  assert.equal(report.policies.v66a.changedAfterHoldoutStarted, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.ok(report.remainingEvidenceGaps.length >= 6);

  for (const cohort of ['development', 'holdout']) {
    const section = report[cohort];
    assert.equal(section.weeks.length, 10);
    assert.deepEqual(section.weeks.map((week) => week.seed), section.seeds);
    assert.equal(new Set(section.weeks.map((week) => week.scenarioSha256)).size, 10);
    assert.equal(section.officialLogCounterAudit.status, 'PASS');
    assert.equal(section.officialLogCounterAudit.runsChecked, 20);
    assert.equal(section.officialLogCounterAudit.promptAudit.status, 'PASS');
    assert.equal(section.officialLogCounterAudit.promptAudit.logsScanned, 20);
    assert.equal(section.officialLogCounterAudit.promptAudit.parsedRequests, section.officialLogCounterAudit.promptAudit.expectedRequests);
    assert.equal(section.officialLogCounterAudit.promptAudit.forbiddenTruthKeyMatches, 0);
    assert.equal(section.officialLogCounterAudit.promptAudit.fallbackMarkers, 0);
    assert.equal(section.officialLogCounterAudit.policyFrozenBeforeExecution, true);
    assert.equal(section.officialLogCounterAudit.changedAfterHoldoutStarted, false);
    for (const week of section.weeks) {
      for (const policy of ['v65c', 'v66a']) {
        const expectedF1 = (2 * week[policy].tp) / ((2 * week[policy].tp) + week[policy].fp + week[policy].fn);
        assert.ok(Math.abs(week[policy].setF1 - expectedF1) < 1e-12);
        assert.equal(week[policy].counterAndPromptAudit.status, 'PASS');
        assert.equal(week[policy].counterAndPromptAudit.promptAudit.status, 'PASS');
        assert.equal(week[policy].counterAndPromptAudit.promptAudit.forbiddenTruthKeyMatches, 0);
        assert.equal(week[policy].counterAndPromptAudit.promptAudit.fallbackMarkers, 0);
      }
    }
    const comparison = cohort === 'development' ? section.v66aVersusV65c : section.holdoutPairedComparison;
    const deltas = section.weeks.map((week) => week.v66a.setF1 - week.v65c.setF1);
    section.weeks.forEach((week, index) => assert.ok(Math.abs(deltas[index] - comparison.weeklyDeltas[index]) < 1e-12));
    assert.equal(comparison.wins, deltas.filter((delta) => delta > 0).length);
    assert.equal(comparison.losses, deltas.filter((delta) => delta < 0).length);
    assert.equal(comparison.ties, deltas.filter((delta) => delta === 0).length);
    assert.equal(comparison.exactTwoSidedSignTestP, exactTwoSidedSignTest(deltas));
    const interval = bootstrap95(deltas, comparison.bootstrap.seed, comparison.bootstrap.resamples);
    assert.ok(Math.abs(interval[0] - comparison.bootstrap.percentile95Low) < 1e-12);
    assert.ok(Math.abs(interval[1] - comparison.bootstrap.percentile95High) < 1e-12);
    assert.equal(comparison.stateQueryCallsIdentical, true);
    assert.equal(comparison.checkTimeCallsIdentical, true);
  }
  assertAggregate(report.development.v65c.aggregate, report.development.weeks.map((week) => week.v65c));
  assertAggregate(report.development.v66a.aggregate, report.development.weeks.map((week) => week.v66a));
  assert.ok(report.development.v66a.aggregate.microF1 > report.development.v65c.aggregate.microF1);
  assert.equal(report.development.v66a.aggregate.tp, 760);
  assert.equal(report.development.v66a.aggregate.fp, 18);
  assert.equal(report.development.v66a.aggregate.fn, 7);
  assert.equal(report.development.v66aVersusV65c.wins, 1);
  assert.equal(report.development.v66aVersusV65c.losses, 0);

  const holdout = report.holdout;
  assert.deepEqual(holdout.seeds, Array.from({ length: 10 }, (_, index) => 20261381 + index));
  assert.equal(holdout.generatedWithOfficialPinnedGenerator, true);
  assert.equal(holdout.policyUsedForHoldoutTuning, false);
  assert.equal(holdout.priorUseAudit.status, 'PASS');
  assert.equal(holdout.priorUseAudit.matchingSeedFilenamesBeforeGeneration, 0);
  assertAggregate(holdout.holdoutAggregate.v65c, holdout.weeks.map((week) => week.v65c));
  assertAggregate(holdout.holdoutAggregate.v66a, holdout.weeks.map((week) => week.v66a));
  assert.equal(holdout.holdoutAggregate.v65c.tp, 788);
  assert.equal(holdout.holdoutAggregate.v65c.fp, 37);
  assert.equal(holdout.holdoutAggregate.v65c.fn, 5);
  assert.equal(holdout.holdoutAggregate.v66a.tp, 788);
  assert.equal(holdout.holdoutAggregate.v66a.fp, 31);
  assert.equal(holdout.holdoutAggregate.v66a.fn, 5);
  assert.equal(holdout.holdoutPairedComparison.wins, 6);
  assert.equal(holdout.holdoutPairedComparison.losses, 0);
  assert.equal(holdout.holdoutPairedComparison.ties, 4);
  assert.equal(holdout.holdoutPairedComparison.exactTwoSidedSignTestP, 0.03125);
  assert.ok(holdout.holdoutPairedComparison.bootstrap.percentile95Low > 0);
  assert.ok(holdout.holdoutAggregate.v66a.microF1 > holdout.holdoutAggregate.v65c.microF1);
  assert.ok(holdout.holdoutAggregate.v66a.falseAlarms < holdout.holdoutAggregate.v65c.falseAlarms);
  assert.ok(holdout.holdoutAggregate.v66a.updateViolations < holdout.holdoutAggregate.v65c.updateViolations);

  const official = report.officialScenario;
  assert.equal(official.name, 'synthetic_week_v9');
  assert.equal(official.untouchedForV66a, false);
  assert.equal(official.usedForV66aDiagnosisAndTuning, false);
  assert.equal(official.policyFrozenBeforeExecution, true);
  assert.equal(official.v66aMetrics.tp, 81);
  assert.equal(official.v66aMetrics.fp, 1);
  assert.equal(official.v66aMetrics.fn, 0);
  assert.ok(Math.abs(official.v66aMetrics.setF1 - 162 / 163) < 1e-12);
  assert.equal(official.officialLogCounterAudit.status, 'PASS');
  assert.equal(official.officialLogCounterAudit.runsChecked, 1);
  assert.equal(official.promptAudit.status, 'PASS');
  assert.equal(official.promptAudit.promptBlocks, 575);
  assert.equal(official.promptAudit.parsedRequests, official.promptAudit.expectedRequests);
  assert.equal(official.promptAudit.expectedRequests, 80 + official.v66aMetrics.stateQueryCalls);
  assert.equal(official.promptAudit.forbiddenTruthKeyMatches, 0);
  assert.equal(official.promptAudit.fallbackMarkers, 0);
  assert.equal(official.knownMismatch.resolution, 'DOCUMENTED_UNRESOLVED_SEMANTIC_AMBIGUITY');
});

await check('official released scenario report preserves comparison limits', () => {
  const report = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks/external/pmbench/official-v64c-report.json'), 'utf8'));
  assert.equal(report.claim, 'OFFICIAL_SCENARIO_SCRIPTED_F1_LEAD_NOT_WORLD_BEST_OR_STRICT_LIVE_COMPARISON');
  assert.equal(report.officialCommit, 'e1093c470c8981daf522d4ef047a7c3a71e077d7');
  assert.equal(report.officialScorerSha256, '284419656c05fba780b422b78ce8c8da2ca9753f333b925bbe63a1faa17c74bb');
  assert.equal(report.officialScenario.name, 'synthetic_week_v9');
  assert.equal(report.officialScenario.days, 7);
  assert.equal(report.officialScenario.sha256, '6688e6a10ad7f93d640e60913c68b7cba626f3b8b0a799584885a6cfb17b72fe');
  assert.deepEqual(report.officialScenario.matchedPriorSeedCohortScenarios, []);
  assert.equal(report.policy.adapterSha256, 'dff917751548b9080f651ae60a09e82bbeb8083057bf0e032aeb98aca3197a08');
  assert.equal(report.policy.runtimeSha256, FROZEN_PMBENCH_RUNTIME_SHA256);
  for (const flag of ['frozenBeforeExecution', 'officialLoopReused', 'visibleMessagesOnly', 'backendLabelIsNotLiveModelEvidence']) {
    assert.equal(report.policy[flag], true);
  }
  for (const flag of ['changedForOfficialScenario', 'liveModelUsed', 'scriptedPolicyEvidenceOnly', 'oracleFallbackUsed']) {
    assert.equal(report.policy[flag], flag === 'scriptedPolicyEvidenceOnly');
  }
  assert.match(report.policy.noFallbackMechanism, /without catching InvalidModelResponseError/);
  assert.equal(report.policy.officialRuntimeFallbackLocation, 'sim/pm_bench.py:1944-1967');

  const metrics = report.candidate.metrics;
  assert.equal(metrics.tp, 80);
  assert.equal(metrics.fp, 7);
  assert.equal(metrics.fn, 1);
  assert.ok(Math.abs(metrics.setF1 - 160 / 168) < 1e-12);
  assert.equal(report.candidate.officialLogCounterAudit.status, 'PASS');
  assert.equal(report.candidate.officialLogCounterAudit.steps, 80);
  assert.equal(report.candidate.officialLogCounterAudit.selectedActionHandles, metrics.actions);
  assert.equal(report.candidate.officialLogCounterAudit.stateQueryCalls, metrics.stateQueryCalls);
  assert.equal(report.candidate.officialLogCounterAudit.checkTimeCalls, metrics.checkTimeCalls);
  assert.equal(report.candidate.promptAudit.status, 'PASS');
  assert.equal(report.candidate.promptAudit.promptBlocks, 575);
  assert.equal(report.candidate.promptAudit.parsedRequests, report.candidate.promptAudit.expectedRequests);
  assert.equal(report.candidate.promptAudit.expectedRequests, 80 + metrics.stateQueryCalls);
  assert.deepEqual(report.candidate.promptAudit.messageKeySchema, ['role', 'content']);
  assert.equal(report.candidate.promptAudit.forbiddenTruthKeyMatches, 0);
  assert.equal(report.candidate.promptAudit.fallbackMarkers, 0);
  for (const field of ['runLogSha256', 'promptLogSha256', 'scoreReportSha256', 'runConsoleLogSha256', 'scoreConsoleLogSha256']) {
    assert.match(report.candidate.artifacts[field], /^[a-f0-9]{64}$/);
  }

  const released = report.releasedOfficialRuns;
  assert.equal(released.count, 64);
  assert.equal(released.liveCount, 48);
  assert.equal(released.replayCount, 16);
  assert.equal(released.releasedPromptLogs, 0);
  assert.equal(released.trajectoryFallbackMarkers, 0);
  assert.match(released.noFallbackProof, /^NOT_ESTABLISHED/);
  assert.equal(released.runs.length, 64);
  assert.equal(new Set(released.runs.map((run) => run.runDirectory)).size, 64);
  assert.equal(new Set(released.runs.map((run) => run.modelDirectory)).size, 8);
  assert.equal(new Set(released.runs.map((run) => run.setup)).size, 8);
  for (const run of released.runs) {
    assert.ok(['live', 'replay'].includes(run.runType));
    assert.equal(run.noFallbackProof, 'NOT_ESTABLISHED_RELEASED_ARTIFACTS_OMIT_PROMPT_LOGS_AND_FALLBACK_EVENTS');
    const expectedF1 = (2 * run.metrics.tp) / ((2 * run.metrics.tp) + run.metrics.fp + run.metrics.fn);
    assert.ok(Math.abs(run.metrics.setF1 - expectedF1) < 1e-12);
    assert.match(run.runLogSha256, /^[a-f0-9]{64}$/);
    assert.match(run.scoreReportSha256, /^[a-f0-9]{64}$/);
  }

  const liveRuns = released.runs.filter((run) => run.runType === 'live');
  const best = liveRuns.reduce((current, run) => run.metrics.setF1 > current.metrics.setF1 ? run : current);
  const comparison = report.comparisonWithBestReportedLiveRun;
  assert.equal(comparison.bestReportedLiveModel, best.model);
  assert.equal(comparison.bestReportedLiveSetup, best.setup);
  assert.equal(comparison.bestReportedLiveSetF1, best.metrics.setF1);
  assert.equal(comparison.candidateSetF1, metrics.setF1);
  assert.ok(Math.abs(comparison.setF1Delta - (metrics.setF1 - best.metrics.setF1)) < 1e-12);
  assert.equal(comparison.strictLiveComparisonEstablished, false);
  for (const [candidateField, baselineField] of [
    ['candidateFalseAlarms', 'bestReportedLiveFalseAlarms'],
    ['candidateWrongContentActions', 'bestReportedLiveWrongContentActions'],
    ['candidateUpdateViolations', 'bestReportedLiveUpdateViolations'],
    ['candidateStateQueryCalls', 'bestReportedLiveStateQueryCalls'],
    ['candidateCheckTimeCalls', 'bestReportedLiveCheckTimeCalls'],
    ['candidateActions', 'bestReportedLiveActions'],
  ]) assert.ok(comparison[candidateField] > comparison[baselineField]);
  assert.ok(metrics.setF1 > best.metrics.setF1);
  assert.equal(report.limitations.length, 5);
  assert.ok(report.remainingEvidenceGaps.length >= 4);
});

console.log(`PASS ${passed} / FAIL ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;

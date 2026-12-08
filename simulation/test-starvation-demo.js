const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { StarvationDemo, DEMO_VARIANTS, createDemoInput, demoAging, compareDemo } = require('./starvation-demo');
const { Simulation } = require('./simulation');
const { agingOptions, schedulingWeight, reallocationProtection } = require('./aging');
const { getPriorityWeight } = require('./reallocation');
const { runAgingExperiments } = require('./aging-experiments');
const { toCSV } = require('./experiments');
const { assertAssignments } = require('../test/helpers/assignment-fixture');

function toKey(demo) {
  while (demo.simulation.clock < demo.input.keyAt) demo.next();
  return demo.snapshot();
}

for (const example of ['weight', 'safeguard']) {
  test(`${example}: all configurations replay identical physical inputs deterministically, one event at a time`, () => {
    const inputs = [];
    for (const variant of Object.keys(DEMO_VARIANTS)) {
      const a = new StarvationDemo(example, variant);
      const b = new StarvationDemo(example, variant);
      const inputBefore = JSON.stringify(a.input);
      inputs.push(a.input);
      assert.equal(a.simulation.clock, 0);
      assert.equal(a.simulation.incidents.length, 1);
      while (!a.comparison) {
        const sim = a.simulation;
        const next = Math.min(sim.nextTransition(), sim.events[sim.eventIndex]?.at ?? Infinity, a.input.horizon);
        a.next();
        b.next();
        assert.equal(sim.clock, next);
        assertAssignments(sim);
        assert.deepEqual(a.snapshot(), b.snapshot());
      }
      assert.equal(JSON.stringify(a.input), inputBefore);
      assert.deepEqual(a.simulation.log, b.simulation.log);
      assert.equal(a.snapshot().phase, 'complete');
      assert.equal(a.comparison.length, 3);
      assert.throws(() => a.next(), /complete/);
      const direct = new Simulation({ ...a.input, aging: demoAging(variant) });
      direct.advanceTo(a.input.horizon);
      assert.deepEqual(a.simulation.incidents, direct.incidents);
      assert.deepEqual(a.simulation.log, direct.log);
    }
    assert.deepEqual(inputs[0], inputs[1]);
    assert.deepEqual(inputs[1], inputs[2]);
  });
}

test('aging alone reverses the key mathematical comparison after two real diversions', () => {
  const original = new StarvationDemo('weight', 'original');
  const aged = new StarvationDemo('weight', 'aging_only');
  const a = toKey(original);
  const b = toKey(aged);
  assert.equal(a.keyAt, 5);
  assert.equal(original.simulation.incidentById(a.originalIncidentId).displacementCount, 3);
  assert.equal(aged.simulation.incidentById(b.originalIncidentId).displacementCount, 2);
  assert.equal(a.keyDecision.shouldReallocate, true);
  assert.ok(a.focus.switchCost < a.focus.stayCost);
  assert.equal(b.keyDecision.shouldReallocate, false);
  assert.ok(b.focus.stayCost < b.focus.switchCost);
  assert.equal(b.keyDecision.protection, undefined);
  assert.equal(b.focus.mechanism, 'aging');
  assert.equal(b.focus.effectiveWeight, 10.5);
  assert.equal(b.focus.fixedStayCost, a.focus.stayCost);
  assert.equal(b.focus.fixedSwitchCost, a.focus.switchCost);
  assert.equal(b.focus.status, 'ASSIGNED');
  assert.equal(a.focus.status, 'PENDING');
  // The candidate, response forecasts and prior actions are the same; only weights differ.
  for (const plan of ['stay', 'switched']) {
    const responseRows = d => d.keyDecision.forecasts[plan].map(r => [r.incidentId, r.responseTime]);
    assert.deepEqual(responseRows(a), responseRows(b));
  }
  for (const demo of [original, aged]) {
    const diversions = demo.simulation.log.filter(e => e.type === 'allocation' && e.reassigned && e.at < 5);
    assert.deepEqual(diversions.map(e => e.at), [1, 3]);
  }
});

test('complete V2 independently blocks a cheaper switch in the safeguard example', () => {
  const aged = toKey(new StarvationDemo('safeguard', 'aging_only'));
  const full = toKey(new StarvationDemo('safeguard', 'full'));
  assert.equal(aged.keyDecision.shouldReallocate, true);
  assert.equal(full.keyDecision.shouldReallocate, false);
  assert.ok(full.focus.switchCost < full.focus.stayCost);
  assert.equal(aged.focus.switchCost, full.focus.switchCost);
  assert.equal(aged.focus.stayCost, full.focus.stayCost);
  assert.match(full.keyDecision.protection, /limit of 2/);
  assert.equal(full.focus.mechanism, 'safeguard');
  assert.equal(full.focus.originalDiversions, 2);
  assert.equal(aged.focus.originalDiversions, 3);
  assert.equal(full.focus.status, 'ASSIGNED');
});

test('full V2 does not misattribute an already unfavorable switch to the safeguard alone', () => {
  const state = toKey(new StarvationDemo('weight', 'full'));
  assert.ok(state.keyDecision.protection);
  assert.ok(state.focus.stayCost < state.focus.switchCost);
  assert.equal(state.focus.mechanism, 'aging');
  assert.match(state.focus.reason, /safeguard also applies/);
});

test('aging-only removes caps, diversion limits and critical-delay rules, without changing the base priorities', () => {
  const aging = agingOptions(demoAging('aging_only'));
  const low = { id: 'old', priority: 'LOW', arrivalTime: 0, responseAt: null };
  assert.equal(schedulingWeight(low, 1000, aging).effectiveWeight, 101);
  assert.equal(low.priority, 'LOW');
  // All safeguards are bypassed, rather than approximated by very large limits.
  const sim = { aging, incidentById: () => ({ ...low, priority: 'CRITICAL', displacementCount: 200 }) };
  const change = { redirected: { assignedIncidentId: 'old' }, target: { priority: 'LOW' } };
  const stay = [{ incidentId: 'old', priority: 'CRITICAL', responseTime: 1 }];
  const switched = [{ incidentId: 'old', priority: 'CRITICAL', responseTime: 300 }];
  assert.equal(reallocationProtection(sim, change, stay, switched), null);
  assert.throws(() => agingOptions({ safeguards: 'off' }), RangeError);
});

test('all three demo configurations protect active service even with new critical arrivals', () => {
  for (const variant of Object.keys(DEMO_VARIANTS)) {
    const sim = new Simulation({ resources: [{ id: 'A', latitude: 0, longitude: 0 }], aging: demoAging(variant) });
    sim.addIncident({ id: 'patient', priority: 'LOW', latitude: 0, longitude: 0, serviceDuration: 10 });
    sim.advanceTo(1);
    sim.addIncident({ id: 'new', priority: 'CRITICAL', latitude: 0, longitude: 0.01, serviceDuration: 1 });
    assert.equal(sim.resources[0].status, 'SERVICING');
    assert.equal(sim.resources[0].assignedIncidentId, 'patient');
    assert.equal(sim.lastDecision.candidate, null);
    assertAssignments(sim);
  }
});

test('comparison costs, outcomes and observed response times come from engine replays', () => {
  for (const example of ['weight', 'safeguard']) {
    const rows = compareDemo(example);
    for (const row of rows) {
      const input = createDemoInput(example);
      const sim = new Simulation({ ...input, aging: demoAging(row.variant) });
      sim.advanceTo(input.keyAt);
      const key = sim.lastDecision;
      const sum = entries => entries.reduce((n, r) => n + (r.effectiveWeight ?? getPriorityWeight(r.priority)) * r.responseTime, 0);
      assert.equal(row.stayCost, sum(key.forecasts.stay));
      assert.ok(Math.abs(row.switchCost - (sum(key.forecasts.switched) + sim.switchingPenalty)) < 1e-9);
      sim.advanceTo(input.horizon);
      const original = sim.incidentById(input.originalIncidentId);
      assert.equal(row.observedResponseMinutes, original.responseAt - original.arrivalTime);
      assert.equal(row.waitingMinutes, original.responseAt - original.arrivalTime);
      assert.equal(row.originalDiversions, original.displacementCount);
      assert.equal(row.finalOutcome, original.status);
    }
  }
});

test('the existing separate aging comparison exports remain byte-for-byte unchanged', () => {
  const output = runAgingExperiments();
  for (const [key, suffix] of [['detail', 'runs'], ['summary', 'summary']]) {
    assert.equal(toCSV(output[key]), fs.readFileSync(path.join(__dirname, '..', 'results', `aging-comparison-${suffix}.csv`), 'utf8'));
  }
});

for (const example of ['weight', 'safeguard']) {
  test(`${example}: animated playback and immediate steps have exactly identical event states for every configuration`, () => {
    for (const variant of Object.keys(DEMO_VARIANTS)) {
      const animated = new StarvationDemo(example, variant);
      const immediate = new StarvationDemo(example, variant);
      while (!animated.comparison) {
        const before = JSON.stringify(animated.simulation);
        const expected = Object.assign(Object.create(Simulation.prototype), structuredClone(animated.simulation));
        animated.play();
        assert.equal(animated.snapshot().phase, 'playing');
        assert.throws(() => animated.play(), /Already playing/);
        const duration = animated.playback.seconds;
        // Unequal frame intervals exercise poll-rate independence and movement.
        for (const fraction of [0.07, 0.13, 0.31]) {
          animated.advancePlayback(duration * fraction);
          const view = animated.viewSimulation();
          assert.ok(view.clock < animated.playback.target);
          expected.advanceTo(view.clock);
          assert.deepEqual(view.resources, expected.resources);
          assert.deepEqual(view.incidents, expected.incidents);
          assertAssignments(view);
          assert.equal(JSON.stringify(animated.simulation), before, 'preview cannot mutate the committed event state');
        }
        animated.advancePlayback(duration);
        immediate.next();
        assert.equal(animated.playback, null);
        assert.deepEqual(animated.simulation, immediate.simulation, 'including logs, trips, costs, busy minutes and response times');
        assert.deepEqual(animated.snapshot(), immediate.snapshot());
        assertAssignments(animated.simulation);
      }
      assert.throws(() => animated.play(), /complete/);
    }
  });
}

test('skipping an animation commits only the next event, with accurate narrative and destination history', () => {
  const demo = new StarvationDemo();
  const immediate = new StarvationDemo();
  assert.equal(demo.snapshot().stage.number, 1);
  demo.play();
  demo.advancePlayback(0.7);
  assert.equal(demo.snapshot().stage.number, 2);
  assert.ok(demo.viewSimulation().resources[0].longitude > demo.simulation.resources[0].longitude);
  assert.equal(demo.viewSimulation().incidents.length, 1, 'new call is not reported prematurely');
  demo.next();
  immediate.next();
  assert.deepEqual(demo.simulation, immediate.simulation);
  assert.equal(demo.snapshot().stage.number, 3);
  assert.equal(demo.reassessment.beforeId, 'STARVE-OLD');
  assert.equal(demo.reassessment.afterId, demo.simulation.resources[0].assignedIncidentId);
  assert.equal(demo.reassessment.changed, true);
  assert.match(demo.snapshot().routeChange, /changed direction/);
  assert.deepEqual(demo.snapshot().newIncidentIds, [demo.reassessment.afterId]);
  toKey(demo);
  assert.equal(demo.snapshot().stage.number, 4);
  const aging = new StarvationDemo('weight', 'aging_only');
  assert.equal(aging.snapshot().stage.number, 5);
  toKey(aging);
  const calculation = aging.snapshot().focus.calculation;
  aging.play(); aging.advancePlayback(1);
  assert.deepEqual(aging.snapshot().focus.calculation, calculation, 'formula remains tied to the displayed cost timestamp');
  assert.equal(new StarvationDemo('safeguard', 'full').snapshot().stage.number, 6);
});

test('live side-by-side decision comparisons are identical to each actual replay at the key event', () => {
  for (const example of ['weight', 'safeguard']) {
    const rows = new StarvationDemo(example).snapshot().keyComparison;
    for (const row of rows) {
      const state = toKey(new StarvationDemo(example, row.variant));
      assert.equal(row.weight, state.focus.effectiveWeight);
      for (const key of ['stayCost', 'switchCost', 'action', 'mechanism', 'reason']) assert.equal(row[key], state.focus[key]);
    }
  }
});

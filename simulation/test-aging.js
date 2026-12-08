const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Simulation, STRATEGIES } = require('./simulation');
const { DEFAULT_AGING, agingOptions, schedulingWeight } = require('./aging');
const { createScenario, createStarvationScenario } = require('./scenarios');
const { runExperiments, measure, toCSV } = require('./experiments');
const { runAgingExperiments, measureAging } = require('./aging-experiments');

const unit = { id: 'A', latitude: 0, longitude: 0 };
const call = (id, priority = 'CRITICAL', longitude = 0.2, serviceDuration = 1) =>
  ({ id, priority, latitude: 0, longitude, serviceDuration });
const enabled = agingOptions({ enabled: true });

test('aging preserves fixed medical weights and calculates elapsed report-to-contact wait', () => {
  for (const [priority, base] of [['CRITICAL', 10], ['HIGH', 5], ['MEDIUM', 3], ['LOW', 1]]) {
    const incident = { priority, arrivalTime: 4, responseAt: null };
    assert.equal(schedulingWeight(incident, 14).effectiveWeight, base);
    const weight = schedulingWeight(incident, 14, enabled);
    assert.equal(weight.baseWeight, base);
    assert.equal(weight.waitingMinutes, 10);
    assert.equal(weight.agingFactor, 0.1);
    assert.equal(weight.effectiveWeight, base + 1);
    assert.equal(incident.priority, priority);
    incident.responseAt = 14;
    assert.equal(schedulingWeight(incident, 100, enabled).waitingMinutes, 10);
  }
});

test('weights increase with waiting and configurable caps keep non-critical weights below critical', () => {
  const low = { priority: 'LOW', arrivalTime: 0 };
  assert.equal(schedulingWeight(low, 20, enabled).effectiveWeight, 3);
  assert.equal(schedulingWeight(low, 60, enabled).effectiveWeight, 7);
  assert.equal(schedulingWeight(low, 1000, enabled).effectiveWeight, 9);
  assert.equal(schedulingWeight(low, 1000, enabled).rawWeight, 101);
  assert.equal(schedulingWeight(low, 1000, enabled).capped, true);
  assert.equal(schedulingWeight(low, 1000, agingOptions({ enabled: true, nonCriticalWeightCap: 6 })).effectiveWeight, 6);
  assert.equal(schedulingWeight({ priority: 'CRITICAL', arrivalTime: 0 }, 1000, enabled).effectiveWeight, 110);
  assert.equal(schedulingWeight(low, 1000, agingOptions({ enabled: true, factor: 0 })).effectiveWeight, 1);
});

test('aging settings reject invalid or unsafe ranges and leave the other strategies unchanged', () => {
  for (const options of [null, [], { enabled: 'yes' }, { factor: -1 }, { factor: Infinity },
    { factor: NaN }, { nonCriticalWeightCap: 11 }, { nonCriticalWeightCap: 4 },
    { maxCriticalDelayIncrease: -1 }, { maxDisplacements: 1.5 }]) {
    assert.throws(() => agingOptions(options), RangeError);
  }
  assert.equal(DEFAULT_AGING.enabled, false);
  assert.deepEqual(Object.keys(STRATEGIES), ['fcfs', 'nearest', 'priority', 'dynamic']);
  assert.throws(() => new Simulation({ resources: [unit], strategy: 'priority', aging: { enabled: true } }), RangeError);
});

test('aging selects an older low call ahead of a fresh high call but preserves critical protection', () => {
  for (const freshPriority of ['HIGH', 'CRITICAL']) {
    for (const active of [false, true]) {
      const sim = new Simulation({ resources: [unit], aging: { enabled: active } });
      sim.changeAvailability('A', false);
      sim.addIncident(call('old-low', 'LOW'));
      sim.advanceTo(50);
      sim.addIncident(call('fresh', freshPriority));
      sim.changeAvailability('A', true);
      assert.equal(sim.resources[0].assignedIncidentId,
        active && freshPriority === 'HIGH' ? 'old-low' : 'fresh');
      assert.equal(sim.incidentById('old-low').priority, 'LOW');
    }
  }
});

test('aging itself changes a cost decision and both plans use identical decision-time weights', () => {
  for (const active of [false, true]) {
    const sim = new Simulation({ resources: [unit], switchingPenalty: 430,
      aging: { enabled: active, maxCriticalDelayIncrease: 120, maxDisplacements: 100 } });
    sim.addIncident(call('old'));
    sim.advanceTo(10);
    sim.addIncident(call('new', 'CRITICAL', 0.02));
    const d = sim.lastDecision;
    assert.equal(d.shouldReallocate, !active);
    assert.equal(d.protection, undefined); // Isolate the weight effect from safeguards.
    if (active) {
      for (const entry of d.forecasts.stay) {
        const switched = d.forecasts.switched.find(i => i.incidentId === entry.incidentId);
        assert.equal(entry.effectiveWeight, entry.incidentId === 'old' ? 11 : 10);
        assert.equal(switched.effectiveWeight, entry.effectiveWeight);
        assert.equal(switched.waitingMinutes, entry.waitingMinutes);
      }
      const sum = rows => rows.reduce((s, r) => s + r.effectiveWeight * r.responseTime, 0);
      assert.equal(d.stayCost, sum(d.forecasts.stay));
      assert.ok(Math.abs(d.switchCost - sum(d.forecasts.switched) - 430) < 1e-9);
    }
  }
});

test('the same older critical incident retains its original waiting time across repeated diversions', () => {
  const sim = new Simulation({ ...createStarvationScenario(), aging: { enabled: true } });
  sim.advanceTo(1);
  const old = sim.incidentById('STARVE-OLD');
  assert.equal(old.status, 'PENDING');
  assert.equal(old.displacementCount, 1);
  sim.advanceTo(3);
  assert.equal(old.displacementCount, 2);
  assert.equal(old.arrivalTime, 0);
  assert.equal(schedulingWeight(old, sim.clock, sim.aging).waitingMinutes, 3);
  assert.equal(schedulingWeight(old, sim.clock, sim.aging).effectiveWeight, 10.3);
  sim.advanceTo(5);
  assert.equal(old.displacementCount, 2);
  assert.equal(old.status, 'ASSIGNED');
  assert.equal(sim.lastDecision.shouldReallocate, false);
  assert.match(sim.lastDecision.protection, /limit of 2/);
  assert.ok(sim.lastDecision.switchCost < sim.lastDecision.stayCost);
  sim.advanceTo(90);
  assert.equal(old.status, 'COMPLETED');
  assert.equal(old.arrivalTime, 0);
  assert.equal(old.priority, 'CRITICAL');
});

test('the diversion limit is configurable and disabling mitigation allows the original repeated diversions', () => {
  for (const [active, limit, count] of [[false, 0, 3], [true, 0, 0], [true, 1, 1], [true, 2, 2]]) {
    const sim = new Simulation({ ...createStarvationScenario(), aging: { enabled: active, maxDisplacements: limit } });
    sim.advanceTo(5);
    assert.equal(sim.incidentById('STARVE-OLD').displacementCount, count);
  }
});

test('breakdowns and assignment transfers preserve report time without consuming voluntary diversion limits', () => {
  const sim = new Simulation({ resources: [unit, { ...unit, id: 'B', longitude: 0.19 }], aging: { enabled: true } });
  sim.changeAvailability('B', false);
  sim.addIncident(call('old'));
  sim.advanceTo(2);
  sim.changeAvailability('A', false);
  assert.equal(sim.incidentById('old').arrivalTime, 0);
  assert.equal(sim.incidentById('old').displacementCount, 0);
  sim.advanceTo(5);
  sim.changeAvailability('A', true);
  sim.changeAvailability('B', true);
  assert.equal(sim.incidentById('old').assignedResourceId, 'B');
  assert.equal(sim.incidentById('old').displacementCount, 0);
  assert.equal(schedulingWeight(sim.incidentById('old'), sim.clock, sim.aging).waitingMinutes, 5);
});

test('critical delay safeguard blocks excessive forecast worsening and can be configured', () => {
  for (const allowance of [0, 120]) {
    const sim = new Simulation({ ...createStarvationScenario(), aging: { enabled: true,
      maxCriticalDelayIncrease: allowance, maxDisplacements: 100 } });
    sim.advanceTo(1);
    assert.equal(sim.lastDecision.shouldReallocate, allowance === 120);
    if (allowance === 0) assert.match(sim.lastDecision.protection, /Protect critical/);
  }
});

test('an aged lower-priority call cannot divert a critical ambulance', () => {
  const sim = new Simulation({ resources: [unit], aging: { enabled: true, maxCriticalDelayIncrease: 120 } });
  sim.changeAvailability('A', false);
  sim.addIncident(call('old-low', 'LOW', 0.01));
  sim.advanceTo(100);
  sim.addIncident(call('critical'));
  sim.changeAvailability('A', true);
  sim.reassess(['test reassessment']);
  assert.equal(sim.lastDecision.candidate.targetIncidentId, 'old-low');
  assert.equal(sim.lastDecision.shouldReallocate, false);
  assert.match(sim.lastDecision.protection, /lower medical priority cannot divert/);
  assert.equal(sim.resources[0].assignedIncidentId, 'critical');
});

test('aging never voluntarily reallocates active service, including paused service after a breakdown', () => {
  const sim = new Simulation({ resources: [unit], aging: { enabled: true } });
  sim.addIncident(call('patient', 'LOW', 0, 10));
  sim.advanceTo(1);
  sim.addIncident(call('critical', 'CRITICAL', 0.01));
  assert.equal(sim.resources[0].status, 'SERVICING');
  assert.equal(sim.lastDecision.candidate, null);
  assert.throws(() => sim.detach(sim.resources[0]), RangeError);
  sim.changeAvailability('A', false);
  sim.advanceTo(5);
  sim.changeAvailability('A', true);
  assert.equal(sim.resources[0].status, 'SERVICING');
  assert.equal(sim.resources[0].assignedIncidentId, 'patient');
  assert.equal(sim.reallocations, 0);
  assert.equal(sim.incidentById('patient').responseAt, 0);
});

test('disabled mitigation reproduces all 480 original benchmark runs and 16 summaries exactly', () => {
  const output = runExperiments();
  assert.equal(output.detail.length, 480);
  for (const [key, file] of [['detail', 'experiment-runs.csv'], ['summary', 'experiment-summary.csv']]) {
    assert.equal(toCSV(output[key]), fs.readFileSync(path.join(__dirname, '..', 'results', file), 'utf8'));
  }
  for (const row of output.detail.filter(r => r.strategy === 'dynamic')) {
    const sim = new Simulation({ ...createScenario(row.scenario, row.seed), logEvents: false,
      aging: { enabled: false, factor: 10, maxDisplacements: 0, maxCriticalDelayIncrease: 0 } });
    sim.advanceTo(90);
    for (const [key, value] of Object.entries(measure(sim))) assert.equal(value, row[key]);
  }
});

test('paired experiments reproduce exactly, match original baselines, and retain identical inputs', () => {
  const original = runExperiments();
  const output = runAgingExperiments();
  assert.deepEqual(output, runAgingExperiments());
  assert.equal(output.detail.length, 240);
  assert.equal(output.summary.length, 8);
  for (let i = 0; i < output.detail.length; i += 2) {
    const [baseline, aged] = output.detail.slice(i, i + 2);
    for (const field of ['inputHash', 'seed', 'scenario', 'horizonMinutes', 'fleetSize', 'averageSpeedKmh', 'switchingPenalty', 'total']) {
      assert.equal(baseline[field], aged[field]);
    }
    const old = original.detail.find(r => r.strategy === 'dynamic' && r.scenario === baseline.scenario && r.seed === baseline.seed);
    for (const [key, value] of Object.entries(old)) assert.equal(baseline[key], value);
    assert.equal(aged.unreachedCritical + aged.unreachedHigh + aged.unreachedMedium + aged.unreachedLow, aged.notReached);
    assert.ok(aged.maxIncidentDisplacements <= 2);
  }
});

test('comparison metrics retain fixed medical weights and count unreached calls by priority including en-route calls', () => {
  const sim = new Simulation({ resources: [unit], aging: { enabled: true } });
  sim.addIncident(call('low', 'LOW'));
  sim.advanceTo(10);
  sim.addIncident(call('critical', 'CRITICAL'));
  const m = measureAging(sim);
  assert.equal(m.weightedDelay, 10); // LOW base 1 × wait 10; not effective weight 2 × 10.
  assert.equal(m.maxWaitingMinutes, 10);
  assert.equal(m.unreachedLow, 1);
  assert.equal(m.unreachedCritical, 1);
  assert.equal(m.lowResponseMinutes, null);
});

test('aging remains deterministic under polling and preserves unique reciprocal assignments through outages and stress', () => {
  for (const scenario of ['high', 'breakdown']) {
    const input = createScenario(scenario, 1002);
    const originalInput = JSON.stringify(input);
    const direct = new Simulation({ ...input, aging: { enabled: true } });
    const stepped = new Simulation({ ...input, aging: { enabled: true } });
    direct.advanceTo(90);
    for (let time = 1; time <= 90; time++) {
      stepped.advanceTo(time);
      const assigned = stepped.resources.filter(r => r.assignedIncidentId);
      assert.equal(new Set(assigned.map(r => r.assignedIncidentId)).size, assigned.length);
      for (const r of assigned) assert.equal(stepped.incidentById(r.assignedIncidentId).assignedResourceId, r.id);
      for (const i of stepped.incidents.filter(i => i.assignedResourceId)) {
        assert.equal(stepped.resources.find(r => r.id === i.assignedResourceId).assignedIncidentId, i.id);
      }
    }
    assert.deepEqual(stepped.log, direct.log);
    assert.deepEqual(stepped.incidents, direct.incidents);
    assert.equal(JSON.stringify(input), originalInput);
  }
});

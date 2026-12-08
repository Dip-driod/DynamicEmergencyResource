const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const { createServer } = require('../server');
const { runExperiments, toCSV } = require('../simulation/experiments');

async function startServer(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

function post(base, action, details) {
  return fetch(base + '/api/command', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...details })
  });
}

test('presentation controls step deterministically, lock inputs, replay matched configurations and restore ordinary manual mode', async t => {
  const base = await startServer(t);
  const command = async (action, details) => {
    const response = await post(base, action, details);
    assert.equal(response.status, 200);
    return response.json();
  };
  for (const example of ['weight', 'safeguard']) {
    let state = await command('starvation-start', { example });
    const input = state.guided.input;
    assert.equal(state.mode, 'paused');
    assert.equal(state.clock, 0);
    assert.equal(state.incidents.length, 1);
    assert.equal(state.guided.variant, 'original');
    assert.equal(state.aging.enabled, false);
    await delay(120);
    assert.equal((await fetch(base + '/api/state').then(r => r.json())).clock, 0);
    for (const action of ['incident', 'availability', 'resume', 'speed', 'guided']) {
      assert.equal((await post(base, action)).status, 400);
    }
    for (const variant of ['original', 'aging_only', 'full']) {
      if (variant !== 'original') state = await command('starvation-replay', { variant });
      assert.equal(state.guided.variant, variant);
      assert.deepEqual(state.guided.input, input);
      assert.equal(state.clock, 0);
      assert.equal(state.aging.safeguards, variant === 'full');
      let steps = 0;
      while (state.guided.phase !== 'complete') {
        const before = state.clock;
        state = await command('starvation-next');
        assert.equal(state.mode, 'paused');
        assert.ok(state.clock > before);
        assert.ok(++steps < 30);
        const assigned = state.resources.filter(r => r.assignedIncidentId);
        assert.equal(new Set(assigned.map(r => r.assignedIncidentId)).size, assigned.length);
        for (const r of assigned) assert.equal(state.incidents.find(i => i.id === r.assignedIncidentId).assignedResourceId, r.id);
      }
      assert.equal(state.guided.comparison.length, 3);
      assert.equal(state.clock, input.horizon);
      assert.equal((await post(base, 'starvation-next')).status, 400);
    }
    state = await command('starvation-restart');
    assert.equal(state.guided.variant, 'full');
    assert.equal(state.clock, 0);
    assert.equal(state.guided.comparison, null);
    assert.deepEqual(state.guided.input, input);
    state = await command('starvation-exit');
    assert.equal(state.guided, null);
    assert.equal(state.simulationMode, 'manual');
    assert.equal(state.mode, 'ready');
    assert.equal(state.aging.enabled, false);
    assert.equal(state.resources.length, 3);
    assert.ok(state.resources.every(r => r.status === 'AVAILABLE'));
    assert.deepEqual(state.incidents, []);
  }
  let state = await command('incident', { priority: 'CRITICAL', latitude: 26.17, longitude: 91.75, serviceDuration: 8 });
  assert.equal(state.incidents[0].id, 'MAN-001');
  state = await command('availability', { resourceId: 'AMB-303', available: false });
  assert.equal(state.resources.find(r => r.id === 'AMB-303').status, 'UNAVAILABLE');
  state = await command('availability', { resourceId: 'AMB-303', available: true });
  assert.notEqual(state.resources.find(r => r.id === 'AMB-303').status, 'UNAVAILABLE');
});

test('presentation rejects invalid configurations and does not change automatic simulation controls', async t => {
  const base = await startServer(t);
  for (const details of [{ example: 'missing' }, { variant: 'missing' }]) {
    assert.equal((await post(base, 'starvation-start', details)).status, 400);
  }
  for (const action of ['starvation-next', 'starvation-replay', 'starvation-restart', 'starvation-exit']) {
    assert.equal((await post(base, action)).status, 400);
  }
  await post(base, 'reset', { simulationMode: 'automatic', scenario: 'high' });
  assert.equal((await post(base, 'starvation-start')).status, 400);
  const state = await fetch(base + '/api/state').then(r => r.json());
  assert.equal(state.simulationMode, 'automatic');
  assert.equal(state.scenario, 'high');
  assert.equal(state.guided, null);
  assert.equal(Object.keys(state.config.strategies).length, 4);
  assert.equal(Object.keys(state.config.scenarios).length, 4);
});

for (const enabled of [false, true]) {
  test(`Manual Demo API: three servicing critical calls then three pending critical calls, aging ${enabled}`, async t => {
    const { TRANSFER_LOCATIONS, assertAssignments, assertAssignmentHistory } = require('./helpers/assignment-fixture');
    const base = await startServer(t);
    const command = async (action, details) => {
      const response = await post(base, action, details);
      assert.equal(response.status, 200);
      const state = await response.json();
      assertAssignments(state);
      return state;
    };
    for (const durations of [[8, 8, 8], [12, 5, 12]]) {
      const initial = await command('reset', { simulationMode: 'manual', aging: { enabled } });
      for (const [index, r] of initial.resources.entries()) {
        await command('incident', { priority: 'CRITICAL', latitude: r.latitude, longitude: r.longitude,
          serviceDuration: durations[index] });
      }
      await command('speed', { speed: 1 });
      await command('start');
      await waitForState(base, state => state.clock >= 0.05);
      const servicing = await command('pause');
      assert.ok(servicing.resources.every(r => r.status === 'SERVICING'));
      for (const [latitude, longitude] of TRANSFER_LOCATIONS) {
        const state = await command('incident', { priority: 'CRITICAL', latitude, longitude, serviceDuration: 8 });
        assert.ok(state.resources.every(r => r.status === 'SERVICING'));
        assert.deepEqual(state.resources.map(r => [r.id, r.assignedIncidentId, r.serviceEndsAt]),
          servicing.resources.map(r => [r.id, r.assignedIncidentId, r.serviceEndsAt]));
        assert.ok(state.incidents.slice(3).every(i => i.status === 'PENDING'));
      }
      await command('speed', { speed: 30 });
      await command('resume');
      const completed = await waitForState(base, state => {
        assertAssignments(state);
        return state.incidents.every(i => i.status === 'COMPLETED');
      }, 6500);
      assert.deepEqual(completed.incidents.map(i => i.id), ['MAN-001', 'MAN-002', 'MAN-003', 'MAN-004', 'MAN-005', 'MAN-006']);
      assertAssignmentHistory(completed.log);
      await command('pause');
    }
  });
}

test('aging settings are opt-in, validated, exposed in state, and usable in both modes', async t => {
  const base = await startServer(t);
  const initial = await fetch(base + '/api/state').then(r => r.json());
  assert.equal(initial.aging.enabled, false);
  assert.equal(initial.aging.factor, 0.1);
  for (const simulationMode of ['manual', 'automatic']) {
    const response = await post(base, 'reset', { simulationMode, aging: {
      enabled: true, factor: 0.25, nonCriticalWeightCap: 8, maxCriticalDelayIncrease: 1, maxDisplacements: 1
    } });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.aging.enabled, true);
    assert.equal(state.aging.factor, 0.25);
    assert.equal(state.simulationMode, simulationMode);
  }
  for (const aging of [{ enabled: true, factor: -1 }, { enabled: true, nonCriticalWeightCap: 11 }, null]) {
    assert.equal((await post(base, 'reset', { aging })).status, 400);
  }
  assert.equal((await post(base, 'reset', { strategy: 'fcfs', aging: { enabled: true } })).status, 400);
  const reset = await post(base, 'reset', { simulationMode: 'manual' }).then(r => r.json());
  assert.equal(reset.aging.enabled, false);
  assert.equal(reset.incidents.length, 0);
});

test('starvation guide replays identical reports and exposes the safeguard and decision weights', async t => {
  const base = await startServer(t);
  const before = await post(base, 'starvation-demo', { enabled: false }).then(r => r.json());
  const after = await post(base, 'starvation-demo', { enabled: true }).then(r => r.json());
  assert.equal(before.mode, 'paused');
  assert.equal(after.mode, 'paused');
  assert.equal(before.clock, 5);
  assert.equal(after.clock, 5);
  const reports = state => state.incidents.map(i => [i.id, i.priority, i.arrivalTime, i.latitude, i.longitude, i.serviceDuration]);
  assert.deepEqual(reports(before), reports(after));
  assert.equal(before.incidents[0].displacementCount, 3);
  assert.equal(before.incidents[0].status, 'PENDING');
  assert.equal(after.incidents[0].displacementCount, 2);
  assert.equal(after.incidents[0].status, 'ASSIGNED');
  assert.equal(after.incidents[0].scheduling.baseWeight, 10);
  assert.equal(after.incidents[0].scheduling.waitingMinutes, 5);
  assert.equal(after.incidents[0].scheduling.effectiveWeight, 10.5);
  assert.equal(after.lastDecision.shouldReallocate, false);
  assert.match(after.lastDecision.protection, /limit of 2/);
  const resumed = await post(base, 'resume').then(r => r.json());
  assert.equal(resumed.mode, 'running');
  assert.equal(resumed.guided.phase, 'follow-through');
  const manual = await post(base, 'reset', { simulationMode: 'manual' }).then(r => r.json());
  assert.equal(manual.guided, null);
  assert.equal(manual.resources.length, 3);
});

test('aging experiment API exports separate reproducible CSVs and preserves original downloads', async t => {
  const base = await startServer(t);
  const { runAgingExperiments } = require('../simulation/aging-experiments');
  const expected = runAgingExperiments();
  const result = await fetch(base + '/api/aging-experiments').then(r => r.json());
  assert.deepEqual(result.summary, expected.summary);
  assert.equal(result.runs, 30);
  assert.equal(result.aging.factor, 0.1);
  for (const [suffix, rows] of [['runs', expected.detail], ['summary', expected.summary]]) {
    const csv = await fetch(base + `/api/aging-experiments/${suffix}.csv`);
    assert.match(csv.headers.get('content-disposition'), /aging-comparison-/);
    assert.equal(await csv.text(), toCSV(rows));
  }
  const original = await fetch(base + '/api/experiments/runs.csv');
  assert.equal(await original.text(), toCSV(runExperiments().detail));
});

test('HTTP controls publish the engine state and pause the clock', async t => {
  const base = await startServer(t);
  const command = async (action, details) => {
    const result = await post(base, action, details);
    assert.equal(result.status, 200);
    return result.json();
  };
  const getState = () => fetch(base + '/api/state').then(r => r.json());
  let state = await getState();
  assert.equal(state.mode, 'ready');
  assert.equal(state.resources.length, 3);
  await command('speed', { speed: 30 });
  assert.equal((await command('start')).mode, 'running');
  await delay(125);
  state = await command('pause');
  const paused = state.clock;
  assert.ok(paused > 0);
  const { latitude, longitude, id } = state.resources[0];
  state = await command('incident', { priority: 'CRITICAL', latitude, longitude, serviceDuration: 1 });
  const manual = state.incidents.find(i => i.id === 'MAN-001');
  assert.equal(manual.arrivalTime, paused);
  await command('availability', { available: false, resourceId: id });
  assert.equal((await getState()).resources[0].status, 'UNAVAILABLE');
  await command('availability', { available: true, resourceId: id });
  assert.equal((await getState()).clock, paused);
  assert.equal((await command('resume')).mode, 'running');
  state = await command('reset', { scenario: 'high', strategy: 'fcfs', averageSpeed: 45, switchingPenalty: 3 });
  assert.equal(state.clock, 0);
  assert.equal(state.strategy, 'fcfs');
  assert.equal(state.resources.length, 2);
  assert.equal(state.scenarioInfo.generatedIncidents, 28);
  assert.equal(state.scenarioInfo.fleetSize, 2);
  assert.equal(state.averageSpeed, 45);
  assert.equal(state.switchingPenalty, 3);
  assert.deepEqual(state.incidents, []);
  assert.equal((await post(base, 'reset', { averageSpeed: 0 })).status, 400);
  assert.deepEqual(await getState(), state);
});

test('dashboard assets and CSV downloads are served, and results match the runner', async t => {
  const base = await startServer(t);
  for (const path of ['/', '/dashboard.js', '/dashboard.css', '/dispatch-map.js', '/vendor/leaflet/leaflet.js']) {
    const asset = await fetch(base + path);
    assert.equal(asset.status, 200);
    assert.ok((await asset.text()).length > 100);
  }
  const expected = runExperiments();
  const experiments = await fetch(base + '/api/experiments').then(r => r.json());
  assert.deepEqual(experiments.summary, expected.summary);
  for (const [file, data] of [['summary', expected.summary], ['runs', expected.detail]]) {
    const response = await fetch(base + '/api/experiments/' + file + '.csv');
    assert.match(response.headers.get('content-disposition'), /attachment/);
    assert.equal(await response.text(), toCSV(data));
  }
});

async function waitForState(base, predicate, timeout = 2000) {
  const until = performance.now() + timeout;
  while (performance.now() < until) {
    const state = await fetch(base + '/api/state').then(response => response.json());
    if (predicate(state)) return state;
    await delay(25);
  }
  assert.fail('Timed out waiting for simulation state.');
}

async function setUpActiveServiceAndTrip(base) {
  const serviceReport = await post(base, 'incident', {
    priority: 'LOW', latitude: 26.183, longitude: 91.734, serviceDuration: 60
  });
  assert.equal(serviceReport.status, 200);
  const serviceState = await serviceReport.json();
  const serviceUnit = serviceState.resources.find(resource => resource.id === 'AMB-101');
  assert.equal(serviceUnit.status, 'SERVICING');
  assert.equal(serviceUnit.assignedIncidentId, 'MAN-001');

  const enRouteReport = await post(base, 'incident', {
    priority: 'LOW', latitude: 26.145, longitude: 91.805, serviceDuration: 60
  });
  assert.equal(enRouteReport.status, 200);
  const enRouteState = await enRouteReport.json();
  const enRouteUnit = enRouteState.resources.find(resource => resource.id === 'AMB-202');
  assert.equal(enRouteUnit.status, 'EN_ROUTE');
  return { serviceEndsAt: serviceUnit.serviceEndsAt, incidentId: serviceUnit.assignedIncidentId };
}

test('a manual run stays empty as time advances, and automatic runs only accept scheduled events', async t => {
  const base = await startServer(t);
  let state = await fetch(base + '/api/state').then(response => response.json());
  assert.equal(state.simulationMode, 'manual');
  assert.ok(state.resources.every(resource => resource.status === 'AVAILABLE'));
  assert.equal(state.resources.length, 3);
  assert.deepEqual(state.incidents, []);
  assert.equal(state.scenarioInfo, null);
  await post(base, 'speed', { speed: 30 });
  await post(base, 'start');
  state = await waitForState(base, snapshot => snapshot.clock >= 6);
  assert.deepEqual(state.incidents, []);

  const report = { priority: 'CRITICAL', latitude: 26.16, longitude: 91.74, serviceDuration: 8 };
  state = await post(base, 'incident', report).then(response => response.json());
  assert.equal(state.incidents[0].id, 'MAN-001');
  assert.equal(state.incidents[0].priority, 'CRITICAL');
  state = await post(base, 'reset', { simulationMode: 'automatic', scenario: 'breakdown' })
    .then(response => response.json());
  assert.equal(state.simulationMode, 'automatic');
  assert.deepEqual(state.incidents, []);
  assert.equal(state.scenarioInfo.generatedIncidents, 10);
  assert.equal(state.scenarioInfo.fleetSize, 3);
  assert.equal((await post(base, 'incident', report)).status, 400);
  assert.equal((await post(base, 'availability', { resourceId: 'AMB-101', available: false })).status, 400);
  assert.equal((await post(base, 'guided')).status, 400);
  await post(base, 'start');
  state = await waitForState(base, snapshot => snapshot.clock >= 11);
  assert.ok(state.incidents.length > 0 && state.incidents.every(incident => incident.id.startsWith('INC-')));
  assert.ok(state.log.some(event => event.type === 'breakdown'));
  state = await post(base, 'reset', { simulationMode: 'manual' }).then(response => response.json());
  assert.equal(state.simulationMode, 'manual');
  assert.equal(state.scenario, null);
  assert.deepEqual(state.incidents, []);
  assert.ok(state.resources.every(resource => resource.status === 'AVAILABLE'));
});

test('manual presets reset the fleet without preloading incidents', async t => {
  const base = await startServer(t);
  const presets = [
    ['custom', 3],
    ['normal', 3],
    ['critical', 3],
    ['breakdown', 3],
    ['high', 2]
  ];

  for (const [manualScenario, fleetSize] of presets) {
    const response = await post(base, 'reset', { simulationMode: 'manual', manualScenario });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.simulationMode, 'manual');
    assert.equal(state.manualScenario, manualScenario);
    assert.equal(state.mode, 'ready');
    assert.equal(state.clock, 0);
    assert.equal(state.resources.length, fleetSize);
    assert.ok(state.resources.every(resource => resource.status === 'AVAILABLE'));
    assert.deepEqual(state.incidents, []);
    assert.equal(state.guided, null);
  }

  const invalid = await post(base, 'reset', { simulationMode: 'manual', manualScenario: 'benchmark' });
  assert.equal(invalid.status, 400);
  let state = await post(base, 'incident', {
    priority: 'LOW', latitude: 26.16, longitude: 91.74, serviceDuration: 8
  }).then(response => response.json());
  assert.equal(state.incidents.length, 1);
  state = await post(base, 'reset', { simulationMode: 'manual', manualScenario: 'critical' })
    .then(response => response.json());
  assert.equal(state.resources.length, 3);
  assert.deepEqual(state.incidents, []);

  await post(base, 'reset', { simulationMode: 'manual', manualScenario: 'high' });
  await post(base, 'speed', { speed: 30 });
  await post(base, 'start');
  state = await waitForState(base, snapshot => snapshot.clock >= 3);
  assert.deepEqual(state.incidents, []);
});

test('a running critical incident cannot reassign an ambulance in active service', async t => {
  const base = await startServer(t);
  const { serviceEndsAt, incidentId } = await setUpActiveServiceAndTrip(base);
  await post(base, 'speed', { speed: 30 });
  await post(base, 'start');
  const state = await post(base, 'incident', {
    priority: 'CRITICAL', latitude: 26.18, longitude: 91.74, serviceDuration: 8
  }).then(response => response.json());

  const servicing = state.resources.find(resource => resource.id === 'AMB-101');
  assert.equal(state.mode, 'running');
  assert.equal(servicing.status, 'SERVICING');
  assert.equal(servicing.assignedIncidentId, incidentId);
  assert.equal(servicing.serviceEndsAt, serviceEndsAt);
  assert.equal(servicing.remainingService, null);
  assert.notEqual(state.lastDecision.candidate?.redirectedResourceId, servicing.id);
});

test('pausing preserves active-service state and reassignment eligibility', async t => {
  const base = await startServer(t);
  const { serviceEndsAt, incidentId } = await setUpActiveServiceAndTrip(base);
  await post(base, 'speed', { speed: 30 });
  await post(base, 'start');
  await delay(80);
  const paused = await post(base, 'pause').then(response => response.json());
  const before = paused.resources.find(resource => resource.id === 'AMB-101');
  assert.equal(paused.mode, 'paused');
  assert.equal(before.status, 'SERVICING');
  assert.equal(before.assignedIncidentId, incidentId);
  assert.equal(before.serviceEndsAt, serviceEndsAt);
  assert.equal(before.remainingService, null);

  const after = await post(base, 'incident', {
    priority: 'CRITICAL', latitude: 26.18, longitude: 91.74, serviceDuration: 8
  }).then(response => response.json());
  const servicing = after.resources.find(resource => resource.id === 'AMB-101');
  assert.equal(after.mode, 'paused');
  assert.equal(after.clock, paused.clock);
  assert.equal(servicing.status, 'SERVICING');
  assert.equal(servicing.assignedIncidentId, incidentId);
  assert.equal(servicing.serviceEndsAt, serviceEndsAt);
  assert.equal(servicing.remainingService, null);
  assert.notEqual(after.lastDecision.candidate?.redirectedResourceId, servicing.id);
});

test('manual incident reporting accepts valid coordinates outside experimental bounds', async t => {
  const base = await startServer(t);
  const response = await post(base, 'incident', {
    priority: 'HIGH', latitude: 40.7128, longitude: -74.006, serviceDuration: 8
  });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.incidents[0].latitude, 40.7128);
  assert.equal(state.incidents[0].longitude, -74.006);
  assert.deepEqual(state.config.manualBounds, {
    minLatitude: -90, maxLatitude: 90, minLongitude: -180, maxLongitude: 180
  });
  assert.equal((await post(base, 'incident', {
    priority: 'HIGH', latitude: 90.01, longitude: -74.006, serviceDuration: 8
  })).status, 400);
});

test('one-click guide assigns all three ambulances, then pauses on the real cost-based diversion', async t => {
  const base = await startServer(t);
  await post(base, 'speed', { speed: 30 });
  await post(base, 'reset', { strategy: 'fcfs', switchingPenalty: 900 });
  const state = await post(base, 'guided').then(response => response.json());
  assert.equal(state.simulationMode, 'manual');
  assert.equal(state.mode, 'running');
  assert.equal(state.strategy, 'dynamic');
  assert.equal(state.guided.phase, 'setup');
  assert.equal(state.incidents.length, 3);
  assert.ok(state.resources.every(resource => resource.status === 'EN_ROUTE'));

  const paused = await waitForState(base, snapshot => snapshot.guided.phase === 'review', 6500);
  assert.equal(paused.mode, 'paused');
  assert.equal(paused.clock, 2);
  const { lastDecision: decision, incidents } = paused;
  assert.ok(decision.shouldReallocate && decision.switchCost < decision.stayCost);
  assert.deepEqual(decision.triggers, ['critical incident']);
  assert.equal(decision.switchingPenalty, 5);
  assert.equal(incidents.find(incident => incident.id === 'GUIDE-001').status, 'PENDING');
  assert.equal(incidents.find(incident => incident.id === 'GUIDE-004').assignedResourceId, 'AMB-101');
  const total = forecast => forecast.reduce((sum, { priority, responseTime }) =>
    sum + paused.config.priorityWeights[priority] * responseTime, 0);
  assert.equal(total(decision.forecasts.stay), decision.stayCost);
  assert.ok(Math.abs(total(decision.forecasts.switched) + 5 - decision.switchCost) < 1e-9);
  assert.equal(paused.log.filter(event => event.type === 'allocation' && event.reassigned).length, 1);

  const resumed = await post(base, 'resume').then(response => response.json());
  assert.equal(resumed.guided.phase, 'follow-through');
  assert.equal(resumed.mode, 'running');
  const reset = await post(base, 'reset').then(response => response.json());
  assert.deepEqual(reset.incidents, []);
  assert.equal(reset.guided, null);
});

test('guided playback exposes moving engine positions, pauses at exactly one event and matches immediate stepping', async t => {
  const base = await startServer(t);
  for (const variant of ['original', 'aging_only', 'full']) {
    await post(base, 'starvation-start', { example: 'weight', variant });
    const immediate = await post(base, 'starvation-next').then(r => r.json());
    const initial = await post(base, 'starvation-restart').then(r => r.json());
    const playing = await post(base, 'starvation-play').then(r => r.json());
    assert.equal(playing.guided.phase, 'playing');
    assert.equal(playing.mode, 'running');
    assert.equal((await post(base, 'starvation-play')).status, 400);
    const moving = await waitForState(base, state => state.clock > 0.05);
    assert.ok(moving.clock < 1);
    assert.equal(moving.incidents.length, 1);
    assert.ok(moving.resources[0].longitude > initial.resources[0].longitude);
    const paused = await waitForState(base, state => state.guided.phase === 'review', 5500);
    assert.equal(paused.mode, 'paused');
    assert.equal(paused.clock, 1);
    assert.equal(paused.guided.stepNumber, 1);
    for (const key of ['resources', 'incidents', 'lastDecision', 'log']) assert.deepEqual(paused[key], immediate[key]);
    await delay(100);
    assert.equal((await fetch(base + '/api/state').then(r => r.json())).clock, 1);
  }
});

test('Next Event can skip playback; replay and exit cancel it and restore manual controls', async t => {
  const base = await startServer(t);
  await post(base, 'starvation-start');
  const immediate = await post(base, 'starvation-next').then(r => r.json());
  await post(base, 'starvation-restart');
  await post(base, 'starvation-play');
  await delay(70);
  const skipped = await post(base, 'starvation-next').then(r => r.json());
  assert.equal(skipped.mode, 'paused');
  assert.deepEqual(skipped.resources, immediate.resources);
  assert.deepEqual(skipped.log, immediate.log);
  await post(base, 'starvation-play');
  const replay = await post(base, 'starvation-replay', { variant: 'aging_only' }).then(r => r.json());
  assert.equal(replay.guided.playback, null);
  assert.equal(replay.clock, 0);
  await post(base, 'starvation-play');
  await post(base, 'starvation-exit');
  await delay(150);
  const normal = await fetch(base + '/api/state').then(r => r.json());
  assert.equal(normal.clock, 0);
  assert.equal(normal.guided, null);
  assert.equal(normal.mode, 'ready');
  assert.equal(normal.incidents.length, 0);
  assert.equal(normal.aging.enabled, false);
  assert.equal((await post(base, 'incident', { priority: 'CRITICAL', latitude: 26.18, longitude: 91.74, serviceDuration: 8 })).status, 200);
});

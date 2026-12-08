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

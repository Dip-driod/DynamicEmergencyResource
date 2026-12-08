const assert = require('node:assert/strict');
const { Simulation } = require('../../simulation/simulation');
const { createManualScenario } = require('../../simulation/scenarios');

const TRANSFER_LOCATIONS = [
  [26.15, 91.78],
  [26.14, 91.82],
  [26.15, 91.70]
];

function assertAssignments({ resources, incidents }) {
  assert.equal(new Set(resources.map(r => r.id)).size, resources.length, 'unique ambulance IDs');
  assert.equal(new Set(incidents.map(i => i.id)).size, incidents.length, 'unique incident IDs');
  const owners = resources.filter(r => r.assignedIncidentId !== null);
  assert.equal(new Set(owners.map(r => r.assignedIncidentId)).size, owners.length, 'at most one ambulance per incident');
  const assigned = incidents.filter(i => i.assignedResourceId !== null);
  assert.equal(new Set(assigned.map(i => i.assignedResourceId)).size, assigned.length, 'at most one incident per ambulance');
  for (const r of resources) {
    const incident = incidents.find(i => i.id === r.assignedIncidentId);
    if (r.assignedIncidentId !== null) {
      assert.ok(incident, `known incident for ${r.id}`);
      assert.equal(incident.assignedResourceId, r.id, 'reciprocal incident ownership');
      assert.equal(incident.status, r.status === 'EN_ROUTE' ? 'ASSIGNED' : 'IN_SERVICE');
    }
    assert.equal(Boolean(r.trip), r.status === 'EN_ROUTE', 'only current en-route units retain trips');
    if (r.trip) assert.ok(r.trip.arrivesAt >= r.trip.startedAt);
    if (r.status === 'AVAILABLE') assert.equal(r.assignedIncidentId, null);
  }
  for (const i of incidents) {
    if (i.assignedResourceId !== null) {
      assert.equal(resources.find(r => r.id === i.assignedResourceId)?.assignedIncidentId, i.id);
    } else {
      assert.ok(['PENDING', 'COMPLETED'].includes(i.status));
    }
  }
}

function createAssignmentFixture({ enabled = false, durations = [12, 5, 12], locations = TRANSFER_LOCATIONS,
  resources = createManualScenario().resources, offset = 0.001, inspect = () => {} } = {}) {
  const sim = new Simulation({ resources, aging: { enabled } });
  const history = [];
  const record = sim.record.bind(sim);
  sim.record = (type, message, details = {}) => {
    record(type, message, details);
    assertAssignments(sim);
    const snapshot = JSON.parse(JSON.stringify({
      clock: sim.clock, simulationMode: 'manual', mode: 'running',
      resources: sim.resources, incidents: sim.incidents, lastDecision: sim.lastDecision
    }));
    history.push({ type, message, ...details, snapshot });
    inspect(snapshot, history.at(-1));
  };
  resources.forEach((r, index) => sim.addIncident({
    id: `initial-${index}`, priority: 'CRITICAL', latitude: r.latitude + offset, longitude: r.longitude,
    serviceDuration: durations[index]
  }));
  sim.advanceTo(1);
  assert.ok(sim.resources.every(r => r.status === 'SERVICING'), 'all three must be servicing before new reports');
  const before = sim.resources.map(r => [r.id, r.assignedIncidentId, r.serviceEndsAt]);
  locations.forEach(([latitude, longitude], index) => sim.addIncident({
    id: `queued-${index}`, priority: 'CRITICAL', latitude, longitude, serviceDuration: 8
  }));
  assert.deepEqual(sim.resources.map(r => [r.id, r.assignedIncidentId, r.serviceEndsAt]), before);
  assert.ok(sim.incidents.slice(3).every(i => i.status === 'PENDING'));
  return { sim, history };
}

function finishFixture(sim, inspect = () => {}) {
  // Observe each lifecycle boundary AND intermediate motion, not just final state.
  while (sim.nextTransition() < Infinity) {
    const next = sim.nextTransition();
    assert.ok(next < 500, 'fixture must drain in finite time');
    sim.advanceTo((sim.clock + next) / 2);
    assertAssignments(sim);
    inspect(sim);
    sim.advanceTo(next);
    assertAssignments(sim);
    inspect(sim);
  }
  assert.ok(sim.incidents.every(i => i.status === 'COMPLETED'));
  for (const i of sim.incidents) {
    assert.equal(sim.log.filter(e => e.type === 'arrival' && e.message.endsWith(`at ${i.id}`)).length, 1,
      `exactly one arrival for ${i.id}`);
    assert.equal(sim.log.filter(e => e.type === 'completion' && e.message.endsWith(`completed ${i.id}`)).length, 1);
  }
  assertAssignmentHistory(sim.log);
}

function assertAssignmentHistory(log) {
  const unitToIncident = new Map();
  const incidentToUnit = new Map();
  const reached = new Set();
  let time = -Infinity;
  for (const event of log) {
    assert.ok(event.at >= time, 'chronological event log');
    time = event.at;
    if (event.type === 'decision' && event.shouldReallocate) {
      const { redirectedResourceId, originalIncidentId } = event.candidate;
      assert.equal(unitToIncident.get(redirectedResourceId), originalIncidentId);
      assert.equal(incidentToUnit.get(originalIncidentId), redirectedResourceId);
      unitToIncident.delete(redirectedResourceId);
      incidentToUnit.delete(originalIncidentId);
    } else if (event.type === 'allocation') {
      assert.equal(unitToIncident.has(event.resourceId), false, 'history cannot double-book an ambulance');
      assert.equal(incidentToUnit.has(event.incidentId), false, 'history cannot double-book an incident');
      unitToIncident.set(event.resourceId, event.incidentId);
      incidentToUnit.set(event.incidentId, event.resourceId);
    } else if (event.type === 'arrival' || event.type === 'completion') {
      const [, resourceId, incidentId] = event.message.match(/^(\S+) (?:arrived at|completed) (\S+)$/);
      assert.equal(unitToIncident.get(resourceId), incidentId, 'event must belong to current trip owner');
      assert.equal(incidentToUnit.get(incidentId), resourceId);
      if (event.type === 'arrival') {
        assert.equal(reached.has(incidentId), false, 'no second arrival at the same incident ID');
        reached.add(incidentId);
      } else {
        assert.ok(reached.has(incidentId));
        unitToIncident.delete(resourceId);
        incidentToUnit.delete(incidentId);
      }
    }
  }
  assert.equal(unitToIncident.size, 0, 'completed fixture has no remaining assignment');
  assert.equal(incidentToUnit.size, 0);
  assert.equal(reached.size, 6);
}

module.exports = { TRANSFER_LOCATIONS, assertAssignments, assertAssignmentHistory, createAssignmentFixture, finishFixture };

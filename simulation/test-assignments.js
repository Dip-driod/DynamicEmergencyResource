const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Simulation } = require('./simulation');
const { Incident } = require('./incident');
const { Resource } = require('./resource');
const { assignResource } = require('./allocation');
const { createManualScenario } = require('./scenarios');
const { createAssignmentFixture, finishFixture } = require('../test/helpers/assignment-fixture');

for (const enabled of [false, true]) {
  for (const [name, durations] of [['simultaneous', [8, 8, 8]], ['staggered', [12, 5, 12]]]) {
    test(`six critical manual reports, ${name} completions, aging ${enabled}: unique ownership at every event`, () => {
      const { sim, history } = createAssignmentFixture({ enabled, durations });
      assert.equal(new Set(sim.incidents.map(i => `${i.latitude},${i.longitude}`)).size, 6);
      finishFixture(sim);
      if (name === 'simultaneous') {
        const completions = history.filter(e => e.type === 'completion' && e.snapshot.clock < 10);
        assert.equal(completions.length, 3);
        assert.equal(new Set(completions.map(e => e.snapshot.clock)).size, 1);
        const at = completions[0].snapshot.clock;
        const events = history.filter(e => e.snapshot.clock === at);
        assert.deepEqual(events.slice(0, 3).map(e => e.type), ['completion', 'completion', 'completion']);
        assert.equal(events.filter(e => e.type === 'allocation').length, 3);
      } else {
        const transfer = history.find(e => e.type === 'allocation' && e.reassigned &&
          e.snapshot.lastDecision.candidate.replacementResourceId);
        assert.ok(transfer, 'fixture must exercise an actual assignment transfer');
        const { redirectedResourceId, replacementResourceId, targetIncidentId } = transfer.snapshot.lastDecision.candidate;
        assert.equal(targetIncidentId, 'queued-1', 'exercise a transfer of the second pending call');
        const previous = history[history.indexOf(transfer) - 1].snapshot;
        const donorBefore = previous.resources.find(r => r.id === redirectedResourceId);
        const donorAfter = transfer.snapshot.resources.find(r => r.id === redirectedResourceId);
        assert.equal(donorBefore.assignedIncidentId, targetIncidentId);
        assert.ok(donorBefore.trip);
        assert.equal(donorAfter.trip, null);
        assert.equal(donorAfter.assignedIncidentId, null);
        assert.equal(donorAfter.status, 'AVAILABLE');
        assert.equal(transfer.snapshot.resources.find(r => r.id === replacementResourceId).assignedIncidentId, targetIncidentId);
        // No pending calls remain here: the released unit must stay at its transfer position.
        const donorFinal = sim.resources.find(r => r.id === redirectedResourceId);
        assert.equal(donorFinal.latitude, donorAfter.latitude);
        assert.equal(donorFinal.longitude, donorAfter.longitude);
        const arrival = sim.log.filter(e => e.type === 'arrival' && e.message.endsWith(`at ${targetIncidentId}`));
        assert.equal(arrival.length, 1);
        assert.equal(arrival[0].message, `${replacementResourceId} arrived at ${targetIncidentId}`);
        assert.notEqual(arrival[0].at, donorBefore.trip.arrivesAt);
      }
    });
  }

  test(`different incident IDs at identical coordinates remain separate calls, aging ${enabled}`, () => {
    const { sim } = createAssignmentFixture({ enabled, durations: [8, 8, 8],
      locations: [[26.16, 91.76], [26.16, 91.76], [26.16, 91.76]] });
    assert.equal(new Set(sim.incidents.slice(3).map(i => i.id)).size, 3);
    finishFixture(sim);
  });

  test(`1,000 varied six-call sequences preserve ownership and event history, aging ${enabled}`, () => {
    let seed = 731;
    const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
    let transfers = 0;
    for (let run = 0; run < 1000; run++) {
      // Vary geography as well as service durations; replay the same seeds for both policies.
      const latitudeShift = run % 3 === 0 ? -26.16 : run % 3 === 1 ? 14 : 0;
      const longitudeShift = run % 3 === 0 ? -91.74 : run % 3 === 1 ? -100 : 0;
      const resources = createManualScenario().resources.map(r => ({ ...r,
        latitude: r.latitude + latitudeShift, longitude: r.longitude + longitudeShift }));
      const duration = 5 + Math.floor(random() * 10);
      const durations = run % 2 ? resources.map(() => 5 + Math.floor(random() * 10)) : [duration, duration, duration];
      const locations = resources.map(() => [26.12 + random() * 0.072 + latitudeShift,
        91.662 + random() * 0.153 + longitudeShift]);
      const { sim } = createAssignmentFixture({ enabled, durations, resources, locations });
      finishFixture(sim);
      transfers += sim.log.filter(e => e.type === 'decision' && e.shouldReallocate && e.candidate?.replacementResourceId).length;
    }
    assert.ok(transfers > 0, 'varied sequences must include transfers');
  });
}

test('assignment helper rejects double booking either side before changing any state', () => {
  const a = new Resource({ id: 'A', latitude: 0, longitude: 0 });
  const b = new Resource({ id: 'B', latitude: 0, longitude: 1 });
  const first = new Incident({ id: 'first', priority: 'CRITICAL', latitude: 0, longitude: 2 });
  const second = new Incident({ id: 'second', priority: 'CRITICAL', latitude: 0, longitude: 3 });
  assignResource(first, a);
  const before = JSON.stringify({ a, b, first, second });
  assert.throws(() => assignResource(first, b), /incident.*assigned/i);
  assert.equal(JSON.stringify({ a, b, first, second }), before);
  assert.throws(() => assignResource(second, a), /ambulance.*available/i);
  assert.equal(JSON.stringify({ a, b, first, second }), before);
});

test('duplicate incident and ambulance IDs are rejected instead of aliasing assignment lookups', () => {
  const resources = createManualScenario().resources;
  assert.throws(() => new Simulation({ resources: [resources[0], resources[0]] }), /unique.*ambulance/i);
  const sim = new Simulation({ resources });
  const incident = { id: 'same-id', priority: 'CRITICAL', latitude: 26.16, longitude: 91.76 };
  sim.addIncident(incident);
  const before = JSON.stringify(sim);
  assert.throws(() => sim.addIncident({ ...incident, longitude: 91.80 }), /unique.*incident/i);
  assert.equal(JSON.stringify(sim), before);
});

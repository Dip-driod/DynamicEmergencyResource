const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Simulation } = require('./simulation');
const { calculateDistance } = require('./allocation');

const unit = { id: 'AMB-1', latitude: 26.15, longitude: 91.75 };
const call = (id, priority, longitude, serviceDuration = 5) =>
  ({ id, priority, latitude: 26.15, longitude, serviceDuration });

test('equal-priority diversion can be cheaper even when the new call is farther from the ambulance', () => {
  const resources = [
    { id: 'A', latitude: 0, longitude: 0 },
    { id: 'B', latitude: 0, longitude: 0.01 },
    { id: 'C', latitude: 0, longitude: 0.5 }
  ];
  const critical = (id, longitude, serviceDuration = 2) => ({
    id, priority: 'CRITICAL', latitude: 0, longitude, serviceDuration
  });
  const sim = new Simulation({
    resources, averageSpeed: 60, switchingPenalty: 5,
    events: [
      { at: 1, type: 'incident', incident: critical('old-A', 0.005) },
      { at: 1, type: 'incident', incident: critical('old-B', 0.01) },
      { at: 1, type: 'incident', incident: critical('old-C', 0.5, 60) }
    ]
  });
  sim.advanceTo(1);
  sim.addIncident(critical('new', -0.03));

  const decision = sim.lastDecision;
  assert.equal(decision.candidate.redirectedResourceId, 'A');
  assert.equal(decision.candidate.originalIncidentId, 'old-A');
  assert.equal(decision.candidate.targetIncidentId, 'new');
  assert.ok(calculateDistance(sim.resources[0].trip.origin, sim.incidentById('new')) >
    calculateDistance(sim.resources[0].trip.origin, sim.incidentById('old-A')));

  const weightedTotal = entries => entries.reduce((sum, entry) =>
    sum + entry.responseTime * 10, 0);
  assert.ok(Math.abs(decision.stayCost - 70.03771699005144) < 1e-8);
  assert.ok(Math.abs(decision.switchCost - 63.91822432559555) < 1e-8);
  assert.ok(Math.abs(decision.stayCost - weightedTotal(decision.forecasts.stay)) < 1e-8);
  assert.ok(Math.abs(decision.switchCost -
    (weightedTotal(decision.forecasts.switched) + decision.switchingPenalty)) < 1e-8);
  assert.equal(decision.shouldReallocate, true);
  assert.equal(sim.resources[0].assignedIncidentId, 'new');
});

test('repeated critical diversions can leave an older critical call waiting', () => {
  const reports = [{ at: 0, longitude: 0.1 }];
  for (let index = 1; index <= 8; index++) {
    reports.push({ at: index, longitude: 0.1 - index * 0.01 });
  }
  const events = reports.map(({ at, longitude }, index) => ({
    at, type: 'incident', incident: {
      id: `critical-${index}`, priority: 'CRITICAL', latitude: 0, longitude, serviceDuration: 1
    }
  }));
  const sim = new Simulation({
    resources: [{ id: 'A', latitude: 0, longitude: 0 }],
    averageSpeed: 35, switchingPenalty: 5, events
  });
  sim.advanceTo(6);

  assert.equal(sim.incidentById('critical-0').status, 'PENDING');
  assert.equal(sim.incidentById('critical-0').responseAt, null);
  assert.deepEqual(
    sim.log.filter(event => event.type === 'allocation' && event.reassigned).map(event => event.incidentId),
    ['critical-1', 'critical-2', 'critical-3', 'critical-4', 'critical-5', 'critical-6']
  );
});

test('critical arrival diverts from the current position, then returns the old call to the queue', () => {
  const sim = new Simulation({ resources: [unit], averageSpeed: 60 });
  sim.addIncident(call('low', 'LOW', 91.84));
  sim.advanceTo(2);
  const position = sim.resources[0].longitude;
  assert.ok(position > unit.longitude && position < 91.84);
  sim.addIncident(call('critical', 'CRITICAL', 91.78));
  assert.equal(sim.reallocations, 1);
  assert.ok(sim.lastDecision.switchCost < sim.lastDecision.stayCost);
  assert.equal(sim.incidentById('low').status, 'PENDING');
  assert.equal(sim.incidentById('low').assignedResourceId, null);
  assert.equal(sim.resources[0].assignedIncidentId, 'critical');
  assert.equal(sim.resources[0].trip.origin.longitude, position);
  sim.advanceTo(60);
  assert.equal(sim.incidentById('low').status, 'COMPLETED');
  assert.equal(sim.incidentById('critical').status, 'COMPLETED');
  assert.equal(sim.resources[0].status, 'AVAILABLE');
});

test('a costly switch is rejected and active treatment remains locked', () => {
  const sim = new Simulation({ resources: [unit], switchingPenalty: 1_000, averageSpeed: 60 });
  sim.addIncident(call('first', 'LOW', 91.78));
  sim.addIncident(call('second', 'CRITICAL', 91.76));
  assert.ok(sim.lastDecision.switchCost > sim.lastDecision.stayCost);
  assert.equal(sim.resources[0].assignedIncidentId, 'first');
  sim.advanceTo(4);
  assert.equal(sim.resources[0].status, 'SERVICING');
  sim.addIncident(call('third', 'CRITICAL', 91.78));
  assert.equal(sim.lastDecision.switchCost, null);
  assert.equal(sim.resources[0].assignedIncidentId, 'first');
  assert.equal(sim.reallocations, 0);
});

test('a servicing ambulance completes service before taking a queued incident', () => {
  const sim = new Simulation({ resources: [unit] });
  sim.addIncident(call('in-service', 'LOW', unit.longitude, 5));
  assert.equal(sim.resources[0].status, 'SERVICING');
  const serviceEndsAt = sim.resources[0].serviceEndsAt;
  sim.addIncident(call('queued', 'LOW', unit.longitude + 0.02));
  assert.equal(sim.resources[0].assignedIncidentId, 'in-service');
  assert.equal(sim.resources[0].serviceEndsAt, serviceEndsAt);
  sim.advanceTo(serviceEndsAt - 0.01);
  assert.equal(sim.resources[0].assignedIncidentId, 'in-service');
  assert.equal(sim.resources[0].status, 'SERVICING');
  sim.advanceTo(serviceEndsAt);
  assert.equal(sim.incidentById('in-service').status, 'COMPLETED');
  assert.equal(sim.incidentById('in-service').completionTime, serviceEndsAt);
  assert.equal(sim.resources[0].assignedIncidentId, 'queued');
  assert.equal(sim.resources[0].status, 'EN_ROUTE');
});

test('breakdown releases an en-route call, but pauses and resumes active treatment', () => {
  const sim = new Simulation({ resources: [unit], averageSpeed: 60 });
  sim.addIncident(call('first', 'LOW', 91.79));
  sim.advanceTo(1);
  sim.changeAvailability(unit.id, false);
  assert.equal(sim.incidentById('first').status, 'PENDING');
  assert.equal(sim.resources[0].assignedIncidentId, null);
  assert.equal(sim.breakdownDisplacements, 1);
  assert.deepEqual(sim.lastDecision.triggers, ['resource unavailable']);
  sim.advanceTo(5);
  sim.changeAvailability(unit.id, true);
  assert.deepEqual(sim.lastDecision.triggers, ['resource available']);
  sim.advanceTo(9);
  assert.equal(sim.resources[0].status, 'SERVICING');
  const serviceEnd = sim.resources[0].serviceEndsAt;
  const responseAt = sim.incidentById('first').responseAt;
  sim.changeAvailability(unit.id, false, 12);
  assert.equal(sim.incidentById('first').status, 'IN_SERVICE');
  sim.advanceTo(12);
  assert.equal(sim.resources[0].status, 'SERVICING');
  sim.advanceTo(30);
  assert.equal(sim.incidentById('first').completionTime, serviceEnd + 3);
  assert.equal(sim.incidentById('first').responseAt, responseAt);
});

test('a recovered ambulance can take over an en-route assignment', () => {
  const spare = { ...unit, id: 'AMB-2', longitude: 91.83 };
  const sim = new Simulation({ resources: [unit, spare] });
  sim.changeAvailability(spare.id, false);
  sim.addIncident(call('first', 'HIGH', 91.84));
  sim.advanceTo(2);
  sim.changeAvailability(spare.id, true);
  assert.equal(sim.incidentById('first').assignedResourceId, spare.id);
  assert.equal(sim.resources[0].status, 'AVAILABLE');
  assert.equal(sim.reallocations, 1);
});

test('equal stay and switch costs retain assignments', () => {
  const sim = new Simulation({ resources: [unit], switchingPenalty: 0 });
  sim.addIncident(call('first', 'CRITICAL', 91.78, 0));
  sim.addIncident(call('second', 'CRITICAL', 91.78, 0));
  assert.equal(sim.lastDecision.stayCost, sim.lastDecision.switchCost);
  assert.equal(sim.lastDecision.shouldReallocate, false);
  assert.equal(sim.resources[0].assignedIncidentId, 'first');
});

test('FCFS, nearest-pair and priority baselines use different dispatch criteria', () => {
  const spare = { ...unit, id: 'AMB-2', longitude: 91.80 };
  const events = [
    { at: 1, type: 'incident', incident: call('first', 'LOW', 91.79) },
    { at: 1, type: 'incident', incident: call('near', 'LOW', 91.801) },
    { at: 1, type: 'incident', incident: call('urgent', 'HIGH', 91.76) }
  ];
  const expected = {
    fcfs: ['first', 'AMB-1'],
    nearest: ['near', 'AMB-2'],
    priority: ['urgent', 'AMB-1'],
    dynamic: ['urgent', 'AMB-1']
  };
  for (const [strategy, expectedFirst] of Object.entries(expected)) {
    const sim = new Simulation({ resources: [unit, spare], events, strategy });
    sim.advanceTo(1);
    const first = sim.log.find(event => event.type === 'allocation');
    assert.deepEqual([first.incidentId, first.resourceId], expectedFirst);
    assert.equal(sim.incidents.filter(incident => incident.status === 'PENDING').length, 1);
    assert.equal(new Set(sim.resources.map(resource => resource.assignedIncidentId)).size, 2);
    sim.advanceTo(60);
    assert.ok(sim.incidents.every(incident => incident.status === 'COMPLETED'));
  }
});

test('all strategies keep reciprocal, unique assignments through stress and breakdown runs', () => {
  const { createScenario } = require('./scenarios');
  for (const scenario of ['high', 'breakdown']) {
    for (const strategy of ['fcfs', 'nearest', 'priority', 'dynamic']) {
      const sim = new Simulation({ ...createScenario(scenario, 1002), strategy });
      for (let minute = 0; minute <= 90; minute++) {
        sim.advanceTo(minute);
        const assigned = sim.resources.filter(unit => unit.assignedIncidentId !== null);
        assert.equal(new Set(assigned.map(unit => unit.assignedIncidentId)).size, assigned.length);
        for (const unit of assigned) {
          assert.equal(sim.incidentById(unit.assignedIncidentId).assignedResourceId, unit.id);
          assert.ok(['EN_ROUTE', 'SERVICING', 'UNAVAILABLE'].includes(unit.status));
        }
        for (const incident of sim.incidents) {
          if (incident.status === 'ASSIGNED' || incident.status === 'IN_SERVICE') {
            assert.equal(sim.resources.find(unit => unit.id === incident.assignedResourceId)?.assignedIncidentId, incident.id);
          } else {
            assert.equal(incident.assignedResourceId, null);
          }
        }
      }
    }
  }
});

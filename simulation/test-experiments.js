const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runExperiments, measure, toCSV } = require('./experiments');
const { createScenario } = require('./scenarios');
const { Simulation } = require('./simulation');

test('benchmarks repeat exactly and use the same input volume and settings per seed', () => {
  const output = runExperiments(3);
  assert.deepEqual(output, runExperiments(3));
  assert.equal(output.detail.length, 48);
  assert.equal(output.summary.length, 16);
  for (let offset = 0; offset < 48; offset += 4) {
    const group = output.detail.slice(offset, offset + 4);
    for (const row of group) {
      for (const field of ['seed', 'scenario', 'fleetSize', 'horizonMinutes', 'total', 'criticalTotal']) {
        assert.equal(row[field], group[0][field]);
      }
      assert.equal(row.total, row.responded + row.notReached);
      assert.ok(row.unassigned <= row.notReached && row.completed <= row.responded);
      assert.ok(row.utilisationPercent >= 0 && row.utilisationPercent <= 100);
      if (row.strategy !== 'dynamic') assert.equal(row.reallocations, 0);
    }
  }
  assert.equal(toCSV(output.detail).trim().split('\r\n').length, 49);
  assert.ok(output.summary.some(row => row.strategy === 'dynamic' && row.reallocations > 0));
});

test('engine advances identically with a single jump or repeated polling steps', () => {
  const config = createScenario('breakdown', 1002);
  const direct = new Simulation(config);
  const stepped = new Simulation(config);
  direct.advanceTo(90);
  for (let time = 1; time <= 90; time++) stepped.advanceTo(time);
  assert.deepEqual(stepped.log, direct.log);
  assert.deepEqual(stepped.incidents, direct.incidents);
  const a = measure(stepped);
  const b = measure(direct);
  assert.ok(Math.abs(a.utilisationPercent - b.utilisationPercent) < 1e-9);
  assert.deepEqual({ ...a, utilisationPercent: b.utilisationPercent }, b);
});

test('censored delay includes pending and en-route calls while response means omit both', () => {
  const config = {
    resources: [{ id: 'AMB-1', latitude: 26.15, longitude: 91.75 }],
    events: [
      { at: 1, type: 'incident', incident: { id: 'first', priority: 'HIGH', latitude: 26.15, longitude: 91.8 } },
      { at: 2, type: 'incident', incident: { id: 'second', priority: 'LOW', latitude: 26.15, longitude: 91.75 } }
    ]
  };
  const sim = new Simulation(config);
  sim.advanceTo(4);
  const result = measure(sim);
  assert.equal(result.averageResponseMinutes, null);
  assert.equal(result.criticalResponseMinutes, null);
  assert.equal(result.weightedDelay, 5 * 3 + 2);
  assert.equal(result.unassigned, 1);
  assert.equal(result.notReached, 2);
  assert.equal(result.utilisationPercent, 75);
});

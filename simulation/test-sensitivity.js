const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Simulation } = require('./simulation');
const { PRIORITY_WEIGHTS, priorityWeightsOptions } = require('./reallocation');
const { createScenario } = require('./scenarios');
const { runAgingExperiments } = require('./aging-experiments');
const { toCSV } = require('./experiments');
const {
  BASELINE_CONFIG,
  SENSITIVITY_SWEEPS,
  buildSweepPlan,
  measureExtended,
  runSensitivityExperiments,
  runAblationExperiments,
  runValidationExperiments,
  writeAllExperimentOutputs
} = require('./sensitivity-experiments');

const unit = { id: 'A', latitude: 0, longitude: 0 };

test('priorityWeightsOptions validates inputs and preserves fixed reference weights in Simulation', () => {
  for (const invalid of [
    null, [], { CRITICAL: 0, HIGH: 5, MEDIUM: 3, LOW: 1 },
    { CRITICAL: 5, HIGH: 10, MEDIUM: 3, LOW: 1 },
    { CRITICAL: 10, HIGH: 5, MEDIUM: 3, LOW: -1 },
    { CRITICAL: Infinity, HIGH: 5, MEDIUM: 3, LOW: 1 }
  ]) {
    assert.throws(() => priorityWeightsOptions(invalid), RangeError);
  }
  const sim = new Simulation({
    resources: [unit],
    priorityWeights: { CRITICAL: 10, HIGH: 7, MEDIUM: 4, LOW: 1 },
    aging: { enabled: true }
  });
  assert.deepEqual(sim.priorityWeights, { CRITICAL: 10, HIGH: 7, MEDIUM: 4, LOW: 1 });
  assert.deepEqual(PRIORITY_WEIGHTS, { CRITICAL: 10, HIGH: 5, MEDIUM: 3, LOW: 1 });
});

test('fixed-reference weightedDelay evaluation stays on (10,5,3,1) even when dispatch priorityWeights change', () => {
  const sim = new Simulation({
    resources: [unit],
    priorityWeights: { CRITICAL: 10, HIGH: 7, MEDIUM: 4, LOW: 2 },
    aging: { enabled: true }
  });
  sim.changeAvailability('A', false);
  sim.addIncident({ id: 'H1', priority: 'HIGH', latitude: 0, longitude: 0.2, serviceDuration: 1 });
  sim.addIncident({ id: 'L1', priority: 'LOW', latitude: 0, longitude: 0.2, serviceDuration: 1 });
  sim.advanceTo(10);
  const metrics = measureExtended(sim);
  // Reference weights: HIGH=5, LOW=1 => (5 + 1) * 10 = 60, NOT (7 + 2) * 10 = 90.
  assert.equal(metrics.weightedDelay, 60);
  assert.equal(metrics.averageResponseMinutes, null);
  assert.equal(metrics.criticalResponseMinutes, null);
  assert.equal(metrics.maxReachedResponseMinutes, null);
  assert.equal(metrics.unassigned, 2);
  assert.equal(metrics.enRouteAtCutoff, 0);
  assert.equal(metrics.notReached, 2);
  // Blank CSV cells for missing reached-only metrics, never 0.
  const csv = toCSV([metrics]);
  const [headerLine, valueLine] = csv.trim().split(/\r?\n/);
  const headers = headerLine.split(',');
  const values = valueLine.split(',');
  const row = Object.fromEntries(headers.map((h, idx) => [h, values[idx]]));
  assert.equal(row.averageResponseMinutes, '');
  assert.equal(row.criticalResponseMinutes, '');
  assert.equal(row.lowResponseMinutes, '');
  assert.equal(row.maxReachedResponseMinutes, '');
});

test('sweep plan deduplicates shared defaults and documents excluded unlimited setting', () => {
  const plan = buildSweepPlan();
  assert.equal(plan.entries.length, 27);
  assert.equal(plan.uniqueConfigs.length, 22);
  assert.equal(plan.entries.filter(e => e.isDefault).length, 6);
  const dispSweep = SENSITIVITY_SWEEPS.find(s => s.parameter === 'maxDisplacements');
  assert.deepEqual(dispSweep.values, [1, 2, 3, 4]);
  assert.equal(dispSweep.excluded[0].value, 'unlimited');
});

test('sensitivity and ablation runs are deterministic, isolated, and match aging comparison baselines', () => {
  const s1 = runSensitivityExperiments({ runs: 2, startSeed: 1001 });
  const s2 = runSensitivityExperiments({ runs: 2, startSeed: 1001 });
  assert.equal(toCSV(s1.detail), toCSV(s2.detail));
  assert.equal(toCSV(s1.summary), toCSV(s2.summary));
  assert.equal(s1.detail.length, 22 * 4 * 2);
  assert.equal(s1.summary.length, 27 * 4);

  // Verify input hashes are identical across all configurations for each (scenario, seed)
  const hashes = new Map();
  for (const row of s1.detail) {
    const key = `${row.scenario}::${row.seed}`;
    if (!hashes.has(key)) hashes.set(key, row.inputHash);
    assert.equal(row.inputHash, hashes.get(key));
  }

  // Verify ablation matches aging-comparison exactly on shared variants
  const ablation = runAblationExperiments({ runs: 2, startSeed: 1001 });
  const agingExp = runAgingExperiments(2);
  assert.equal(ablation.detail.length, 3 * 4 * 2);
  assert.equal(ablation.summary.length, 3 * 4);
  for (const [abVariant, agingVariant] of [['original', 'dynamic'], ['aging_safeguards', 'dynamic_aging']]) {
    const abRows = ablation.detail.filter(r => r.variant === abVariant);
    const agRows = agingExp.detail.filter(r => r.strategy === agingVariant);
    assert.equal(abRows.length, agRows.length);
    for (let i = 0; i < abRows.length; i++) {
      assert.equal(abRows[i].inputHash, agRows[i].inputHash);
      assert.equal(abRows[i].weightedDelay, agRows[i].weightedDelay);
      assert.equal(abRows[i].averageResponseMinutes, agRows[i].averageResponseMinutes);
      assert.equal(abRows[i].reallocations, agRows[i].reallocations);
      assert.equal(abRows[i].unassigned + abRows[i].enRouteAtCutoff, abRows[i].notReached);
    }
  }
});

test('summary percentage improvement and coverage denominators are consistent and held-out validation runs cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'erc-sens-'));
  try {
    const { sensitivity, ablation, validation, manifest } = writeAllExperimentOutputs({
      runs: 2,
      startSeed: 1001,
      validationRuns: 2,
      validationStartSeed: 2001,
      outDir: tmpDir
    });
    assert.ok(fs.existsSync(path.join(tmpDir, 'sensitivity-runs.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'sensitivity-summary.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'ablation-runs.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'ablation-summary.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'validation-runs.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'validation-summary.csv')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'experiment-manifest.json')));
    assert.equal(manifest.counts.sensitivityExecutedRuns, sensitivity.detail.length);
    assert.equal(validation.startSeed, 2001);

    for (const row of sensitivity.summary) {
      if (row.isDefault) {
        assert.equal(row.deltaWeightedDelay, 0);
        assert.equal(row.pctWeightedDelayImprovement, 0);
      } else {
        const base = sensitivity.summary.find(r => r.scenario === row.scenario && r.isDefault && r.parameter === row.parameter);
        const expectedPct = ((base.weightedDelay - row.weightedDelay) / base.weightedDelay) * 100;
        assert.ok(Math.abs(row.pctWeightedDelayImprovement - expectedPct) < 1e-9);
      }
      assert.equal(row.totalCriticalResponded <= row.totalCritical, true);
      assert.equal(row.totalLowResponded <= row.totalLow, true);
      if (row.totalCritical > 0) {
        assert.ok(Math.abs(row.criticalCoverage - row.totalCriticalResponded / row.totalCritical) < 1e-12);
      }
    }
    assert.equal(ablation.summary.length, 12);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('existing scenario input creation does not mutate across repeated sensitivity configurations', () => {
  const input = createScenario('breakdown', 1005);
  const snapshot = JSON.stringify(input);
  runSensitivityExperiments({ runs: 1, startSeed: 1005 });
  assert.equal(JSON.stringify(createScenario('breakdown', 1005)), snapshot);
});

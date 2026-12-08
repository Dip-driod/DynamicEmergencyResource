const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Simulation, DEFAULT_AVERAGE_SPEED } = require('./simulation');
const { SCENARIOS, createScenario } = require('./scenarios');
const { DEFAULT_SWITCHING_PENALTY } = require('./reallocation');
const { agingOptions } = require('./aging');
const { measure, mean, toCSV, DEFAULT_RUNS, FIRST_SEED } = require('./experiments');

const AGING_VARIANTS = {
  dynamic: 'Original dynamic',
  dynamic_aging: 'Dynamic with aging and safeguards'
};
const AGING_METRICS = {
  averageResponseMinutes: 'Mean response (min)',
  criticalResponseMinutes: 'Critical response (min)',
  lowResponseMinutes: 'Low response (min)',
  maxWaitingMinutes: 'Max observed wait (min)',
  unreachedCritical: 'Unreached critical',
  unreachedHigh: 'Unreached high',
  unreachedMedium: 'Unreached medium',
  unreachedLow: 'Unreached low',
  reallocations: 'Reallocations',
  utilisationPercent: 'Utilisation (%)',
  weightedDelay: 'Fixed-weight delay'
};

function measureAging(sim) {
  const elapsed = i => (i.responseAt ?? sim.clock) - i.arrivalTime;
  const low = sim.incidents.filter(i => i.priority === 'LOW');
  const reachedLow = low.filter(i => i.responseAt !== null);
  return {
    ...measure(sim), // Always uses ORIGINAL fixed medical weights for evaluation.
    lowResponseMinutes: mean(reachedLow.map(elapsed)),
    maxWaitingMinutes: sim.incidents.length ? Math.max(...sim.incidents.map(elapsed)) : null,
    ...Object.fromEntries(['Critical', 'High', 'Medium', 'Low'].map(priority => [
      `unreached${priority}`, sim.incidents.filter(i => i.priority === priority.toUpperCase() && i.responseAt === null).length
    ])),
    lowTotal: low.length, lowResponded: reachedLow.length,
    voluntaryDisplacements: sim.incidents.reduce((sum, i) => sum + i.displacementCount, 0),
    maxIncidentDisplacements: Math.max(0, ...sim.incidents.map(i => i.displacementCount))
  };
}

function runAgingExperiments(runs = DEFAULT_RUNS, options = {}) {
  if (!Number.isInteger(runs) || runs < 1 || runs > 500) throw new RangeError('Runs must be 1–500.');
  const aging = agingOptions({ ...options, enabled: true });
  const detail = [];
  const summary = [];
  for (const scenario of Object.keys(SCENARIOS)) {
    const rows = [];
    for (let seed = FIRST_SEED; seed < FIRST_SEED + runs; seed++) {
      const input = createScenario(scenario, seed);
      // Includes coordinates, reports, durations, fleet, outages and horizon.
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      for (const strategy of Object.keys(AGING_VARIANTS)) {
        const enabled = strategy === 'dynamic_aging';
        const sim = new Simulation({ ...input, strategy: 'dynamic', logEvents: false, aging: { ...aging, enabled } });
        sim.advanceTo(input.horizon);
        rows.push({
          scenario, strategy, seed, inputHash, horizonMinutes: input.horizon, fleetSize: input.resources.length,
          averageSpeedKmh: DEFAULT_AVERAGE_SPEED, switchingPenalty: DEFAULT_SWITCHING_PENALTY,
          agingEnabled: enabled, agingFactor: aging.factor, nonCriticalWeightCap: aging.nonCriticalWeightCap,
          maxCriticalDelayIncrease: aging.maxCriticalDelayIncrease, maxDisplacements: aging.maxDisplacements,
          ...measureAging(sim)
        });
      }
    }
    detail.push(...rows);
    for (const strategy of Object.keys(AGING_VARIANTS)) {
      const selected = rows.filter(row => row.strategy === strategy);
      const first = selected[0];
      const settings = Object.fromEntries(['horizonMinutes', 'fleetSize', 'averageSpeedKmh', 'switchingPenalty',
        'agingEnabled', 'agingFactor', 'nonCriticalWeightCap', 'maxCriticalDelayIncrease', 'maxDisplacements']
        .map(key => [key, first[key]]));
      summary.push({
        scenario, strategy, runs, firstSeed: FIRST_SEED, ...settings,
        ...Object.fromEntries(Object.keys(AGING_METRICS).map(key => [key, mean(selected.map(row => row[key]))])),
        // Separate the mean of each run's maximum from the maximum over all runs.
        maximumObservedWaitingMinutes: Math.max(...selected.map(row => row.maxWaitingMinutes)),
        responseRuns: selected.filter(row => row.averageResponseMinutes !== null).length,
        criticalResponseRuns: selected.filter(row => row.criticalResponseMinutes !== null).length,
        lowResponseRuns: selected.filter(row => row.lowResponseMinutes !== null).length,
        totalIncidents: selected.reduce((sum, row) => sum + row.total, 0),
        totalResponded: selected.reduce((sum, row) => sum + row.responded, 0),
        totalCritical: selected.reduce((sum, row) => sum + row.criticalTotal, 0),
        totalCriticalResponded: selected.reduce((sum, row) => sum + row.criticalResponded, 0),
        totalLow: selected.reduce((sum, row) => sum + row.lowTotal, 0),
        totalLowResponded: selected.reduce((sum, row) => sum + row.lowResponded, 0),
        meanNotReached: mean(selected.map(row => row.notReached)),
        meanBreakdownDisplacements: mean(selected.map(row => row.breakdownDisplacements)),
        meanVoluntaryDisplacements: mean(selected.map(row => row.voluntaryDisplacements)),
        maxIncidentDisplacements: Math.max(...selected.map(row => row.maxIncidentDisplacements))
      });
    }
  }
  return { detail, summary, runs, firstSeed: FIRST_SEED, aging };
}

if (require.main === module) {
  const result = runAgingExperiments(process.argv[2] === undefined ? undefined : Number(process.argv[2]),
    process.argv[3] === undefined ? {} : { factor: Number(process.argv[3]) });
  const directory = path.join(__dirname, '..', 'results');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'aging-comparison-runs.csv'), toCSV(result.detail));
  fs.writeFileSync(path.join(directory, 'aging-comparison-summary.csv'), toCSV(result.summary));
  console.table(result.summary.map(row => ({ scenario: row.scenario, strategy: row.strategy,
    ...Object.fromEntries(Object.keys(AGING_METRICS).map(key => [key, row[key]?.toFixed(2) ?? '—'])) })));
  console.log(`Wrote ${result.detail.length} paired comparison runs and ${result.summary.length} summaries; original exports unchanged.`);
}

module.exports = { runAgingExperiments, measureAging, AGING_VARIANTS, AGING_METRICS };

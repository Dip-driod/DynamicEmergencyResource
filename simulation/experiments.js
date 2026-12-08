const fs = require('node:fs');
const path = require('node:path');
const { Simulation, STRATEGIES, DEFAULT_AVERAGE_SPEED } = require('./simulation');
const { SCENARIOS, createScenario } = require('./scenarios');
const { calculateWeightedDelay, DEFAULT_SWITCHING_PENALTY } = require('./reallocation');

const DEFAULT_RUNS = 30;
const FIRST_SEED = 1001;

const METRICS = {
  averageResponseMinutes: 'Mean response (min)',
  criticalResponseMinutes: 'Critical response (min)',
  weightedDelay: 'Weighted delay',
  unassigned: 'Unassigned',
  reallocations: 'Reallocations',
  utilisationPercent: 'Utilisation (%)'
};

function mean(values) {
  const observed = values.filter(value => value !== null);
  return observed.length ? observed.reduce((sum, value) => sum + value, 0) / observed.length : null;
}

function measure(sim) {
  const responses = sim.incidents.filter(incident => incident.responseAt !== null);
  const elapsed = incident => (incident.responseAt ?? sim.clock) - incident.arrivalTime;
  return {
    averageResponseMinutes: mean(responses.map(elapsed)),
    criticalResponseMinutes: mean(responses.filter(i => i.priority === 'CRITICAL').map(elapsed)),
    weightedDelay: sim.incidents.reduce((sum, i) => sum + calculateWeightedDelay(i.priority, elapsed(i)), 0),
    unassigned: sim.incidents.filter(i => i.status === 'PENDING').length,
    reallocations: sim.reallocations,
    utilisationPercent: 100 * sim.resources.reduce((sum, r) => sum + r.busyMinutes, 0) /
      (sim.resources.length * sim.clock),
    total: sim.incidents.length,
    responded: responses.length,
    criticalTotal: sim.incidents.filter(i => i.priority === 'CRITICAL').length,
    criticalResponded: responses.filter(i => i.priority === 'CRITICAL').length,
    notReached: sim.incidents.length - responses.length,
    completed: sim.incidents.filter(i => i.status === 'COMPLETED').length,
    breakdownDisplacements: sim.breakdownDisplacements
  };
}

function runExperiments(runs = DEFAULT_RUNS) {
  if (!Number.isInteger(runs) || runs < 1 || runs > 500) throw new RangeError('Runs must be 1–500.');
  const detail = [];
  const summary = [];
  for (const scenario of Object.keys(SCENARIOS)) {
    const rows = [];
    for (let seed = FIRST_SEED; seed < FIRST_SEED + runs; seed++) {
      const { resources, events, horizon } = createScenario(scenario, seed);
      for (const strategy of Object.keys(STRATEGIES)) {
        const sim = new Simulation({ resources, events, strategy, logEvents: false });
        sim.advanceTo(horizon);
        rows.push({
          scenario, strategy, seed, horizonMinutes: horizon, fleetSize: resources.length,
          averageSpeedKmh: DEFAULT_AVERAGE_SPEED, switchingPenalty: DEFAULT_SWITCHING_PENALTY,
          ...measure(sim)
        });
      }
    }
    detail.push(...rows);
    for (const strategy of Object.keys(STRATEGIES)) {
      const selected = rows.filter(row => row.strategy === strategy);
      const metrics = Object.fromEntries(Object.keys(METRICS).map(key => [key, mean(selected.map(row => row[key]))]));
      const first = selected[0];
      summary.push({
        scenario, strategy, runs, firstSeed: FIRST_SEED, horizonMinutes: first.horizonMinutes,
        fleetSize: first.fleetSize, averageSpeedKmh: first.averageSpeedKmh, switchingPenalty: first.switchingPenalty,
        ...metrics,
        responseRuns: selected.filter(row => row.averageResponseMinutes !== null).length,
        criticalResponseRuns: selected.filter(row => row.criticalResponseMinutes !== null).length,
        meanNotReached: mean(selected.map(row => row.notReached)),
        meanCompleted: mean(selected.map(row => row.completed)),
        meanBreakdownDisplacements: mean(selected.map(row => row.breakdownDisplacements)),
        totalIncidents: selected.reduce((sum, row) => sum + row.total, 0),
        totalResponded: selected.reduce((sum, row) => sum + row.responded, 0),
        totalCritical: selected.reduce((sum, row) => sum + row.criticalTotal, 0),
        totalCriticalResponded: selected.reduce((sum, row) => sum + row.criticalResponded, 0)
      });
    }
  }
  return { detail, summary, runs, firstSeed: FIRST_SEED };
}

function toCSV(rows) {
  const keys = Object.keys(rows[0]);
  return [keys, ...rows.map(row => keys.map(key => row[key]))]
    .map(fields => fields.map(value => {
      const field = String(value ?? '');
      return /[",\r\n]/.test(field) ? '"' + field.replaceAll('"', '""') + '"' : field;
    }).join(',')).join('\r\n') + '\r\n';
}

if (require.main === module) {
  const { detail, summary } = runExperiments(process.argv[2] === undefined ? undefined : Number(process.argv[2]));
  const directory = path.join(__dirname, '..', 'results');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'experiment-runs.csv'), toCSV(detail));
  fs.writeFileSync(path.join(directory, 'experiment-summary.csv'), toCSV(summary));
  console.table(summary.map(row => ({
    scenario: row.scenario, strategy: row.strategy,
    ...Object.fromEntries(Object.keys(METRICS).map(key => [key, row[key]?.toFixed(2) ?? '—']))
  })));
  console.log(`Wrote ${detail.length} runs and ${summary.length} summaries to results/.`);
}

module.exports = { runExperiments, measure, toCSV, METRICS, mean, DEFAULT_RUNS, FIRST_SEED };

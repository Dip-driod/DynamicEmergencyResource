const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Simulation, DEFAULT_AVERAGE_SPEED } = require('./simulation');
const { SCENARIOS, createScenario } = require('./scenarios');
const { PRIORITY_WEIGHTS, DEFAULT_SWITCHING_PENALTY, priorityWeightsOptions } = require('./reallocation');
const { DEFAULT_AGING, agingOptions } = require('./aging');
const { mean, toCSV, DEFAULT_RUNS, FIRST_SEED } = require('./experiments');
const { measureAging } = require('./aging-experiments');

const VALIDATION_FIRST_SEED = 2001;

const BASELINE_CONFIG = Object.freeze({
  agingEnabled: true,
  safeguards: true,
  agingFactor: DEFAULT_AGING.factor,
  switchingPenalty: DEFAULT_SWITCHING_PENALTY,
  maxDisplacements: DEFAULT_AGING.maxDisplacements,
  maxCriticalDelayIncrease: DEFAULT_AGING.maxCriticalDelayIncrease,
  nonCriticalWeightCap: DEFAULT_AGING.nonCriticalWeightCap,
  priorityWeights: PRIORITY_WEIGHTS
});

function formatWeightsTuple(weights) {
  return `(${weights.CRITICAL},${weights.HIGH},${weights.MEDIUM},${weights.LOW})`;
}

function makeWeights(tuple) {
  const [CRITICAL, HIGH, MEDIUM, LOW] = tuple;
  return priorityWeightsOptions({ CRITICAL, HIGH, MEDIUM, LOW });
}

const SENSITIVITY_SWEEPS = Object.freeze([
  {
    parameter: 'agingFactor',
    label: 'Aging factor (α)',
    unit: 'weight/min',
    kind: 'numeric',
    defaultValue: DEFAULT_AGING.factor,
    values: [0, 0.05, 0.1, 0.2, 0.5],
    excluded: [],
    apply: value => ({ agingFactor: value })
  },
  {
    parameter: 'switchingPenalty',
    label: 'Switching penalty',
    unit: 'weighted min',
    kind: 'numeric',
    defaultValue: DEFAULT_SWITCHING_PENALTY,
    values: [0, 5, 10, 15, 20],
    excluded: [],
    apply: value => ({ switchingPenalty: value })
  },
  {
    parameter: 'maxDisplacements',
    label: 'Max voluntary diversions',
    unit: 'diversions/incident',
    kind: 'numeric',
    defaultValue: DEFAULT_AGING.maxDisplacements,
    values: [1, 2, 3, 4],
    excluded: [
      {
        value: 'unlimited',
        reason: 'agingOptions enforces integer maxDisplacements in 0..100; unlimited is not explicitly supported without altering model validation.'
      }
    ],
    apply: value => ({ maxDisplacements: value })
  },
  {
    parameter: 'maxCriticalDelayIncrease',
    label: 'Critical delay threshold',
    unit: 'min',
    kind: 'numeric',
    defaultValue: DEFAULT_AGING.maxCriticalDelayIncrease,
    values: [0, 1, 2, 3, 5],
    excluded: [],
    apply: value => ({ maxCriticalDelayIncrease: value })
  },
  {
    parameter: 'nonCriticalWeightCap',
    label: 'Non-critical weight cap',
    unit: 'weight units',
    kind: 'numeric',
    defaultValue: DEFAULT_AGING.nonCriticalWeightCap,
    values: [6, 7, 8, 9],
    excluded: [],
    apply: value => ({ nonCriticalWeightCap: value })
  },
  {
    parameter: 'priorityWeights',
    label: 'Priority weights (C,H,M,L)',
    unit: 'weight tuple',
    kind: 'categorical',
    defaultValue: formatWeightsTuple(PRIORITY_WEIGHTS),
    values: [
      [10, 5, 3, 1],
      [10, 6, 4, 2],
      [10, 4, 2, 1],
      [10, 7, 4, 1]
    ],
    excluded: [],
    formatValue: tuple => formatWeightsTuple(makeWeights(tuple)),
    apply: tuple => ({ priorityWeights: makeWeights(tuple) })
  }
]);

const ABLATION_VARIANTS = Object.freeze({
  original: {
    label: 'Original DCR (no aging, no extra safeguards)',
    reusedFrom: 'aging-comparison:dynamic',
    config: {
      agingEnabled: false,
      safeguards: true,
      agingFactor: DEFAULT_AGING.factor,
      switchingPenalty: DEFAULT_SWITCHING_PENALTY,
      maxDisplacements: DEFAULT_AGING.maxDisplacements,
      maxCriticalDelayIncrease: DEFAULT_AGING.maxCriticalDelayIncrease,
      nonCriticalWeightCap: DEFAULT_AGING.nonCriticalWeightCap,
      priorityWeights: PRIORITY_WEIGHTS
    }
  },
  aging_only: {
    label: 'Aging Only (extra safeguards & cap disabled)',
    reusedFrom: 'new',
    config: {
      agingEnabled: true,
      safeguards: false,
      agingFactor: DEFAULT_AGING.factor,
      switchingPenalty: DEFAULT_SWITCHING_PENALTY,
      maxDisplacements: DEFAULT_AGING.maxDisplacements,
      maxCriticalDelayIncrease: DEFAULT_AGING.maxCriticalDelayIncrease,
      nonCriticalWeightCap: DEFAULT_AGING.nonCriticalWeightCap,
      priorityWeights: PRIORITY_WEIGHTS
    }
  },
  aging_safeguards: {
    label: 'Aging + Safeguards (default V2)',
    reusedFrom: 'aging-comparison:dynamic_aging',
    config: { ...BASELINE_CONFIG }
  }
});

function configSignature(config) {
  return JSON.stringify({
    agingEnabled: config.agingEnabled,
    safeguards: config.safeguards,
    agingFactor: config.agingFactor,
    switchingPenalty: config.switchingPenalty,
    maxDisplacements: config.maxDisplacements,
    maxCriticalDelayIncrease: config.maxCriticalDelayIncrease,
    nonCriticalWeightCap: config.nonCriticalWeightCap,
    priorityWeights: formatWeightsTuple(config.priorityWeights)
  });
}

function buildSweepPlan() {
  const baselineSig = configSignature(BASELINE_CONFIG);
  const uniqueBySignature = new Map();
  const uniqueConfigs = [];
  const entries = [];

  for (const sweep of SENSITIVITY_SWEEPS) {
    for (const rawValue of sweep.values) {
      const valueLabel = sweep.formatValue ? sweep.formatValue(rawValue) : String(rawValue);
      const config = { ...BASELINE_CONFIG, ...sweep.apply(rawValue) };
      const signature = configSignature(config);
      const isDefault = signature === baselineSig;
      let unique = uniqueBySignature.get(signature);
      if (!unique) {
        const configId = isDefault
          ? 'default'
          : `${sweep.parameter}_${valueLabel.replace(/[(),]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')}`;
        unique = {
          configId,
          isDefault,
          parameter: isDefault ? 'baseline' : sweep.parameter,
          valueLabel: isDefault ? 'default' : valueLabel,
          config
        };
        uniqueBySignature.set(signature, unique);
        uniqueConfigs.push(unique);
      }
      entries.push({
        parameter: sweep.parameter,
        parameterLabel: sweep.label,
        unit: sweep.unit,
        kind: sweep.kind,
        settingValue: valueLabel,
        numericValue: sweep.kind === 'numeric' ? Number(rawValue) : null,
        isDefault,
        configId: unique.configId,
        config
      });
    }
  }
  return { uniqueConfigs, entries };
}

function stdDev(values) {
  const observed = values.filter(v => v !== null && Number.isFinite(v));
  if (observed.length === 0) return null;
  if (observed.length === 1) return 0;
  const avg = mean(observed);
  const variance = observed.reduce((sum, v) => sum + (v - avg) ** 2, 0) / (observed.length - 1);
  return Math.sqrt(variance);
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}

function distributionStats(values) {
  const observed = values.filter(v => v !== null && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!observed.length) {
    return { mean: null, sd: null, median: null, q25: null, q75: null, iqr: null };
  }
  const q25 = quantile(observed, 0.25);
  const q75 = quantile(observed, 0.75);
  return {
    mean: mean(observed),
    sd: stdDev(observed),
    median: quantile(observed, 0.5),
    q25,
    q75,
    iqr: q75 - q25
  };
}

function ratio(num, den) {
  return den > 0 ? num / den : null;
}

function diff(candidate, baseline) {
  return candidate !== null && baseline !== null ? candidate - baseline : null;
}

function pctImprovement(baseline, candidate) {
  if (baseline === null || candidate === null || baseline === 0) return null;
  return ((baseline - candidate) / baseline) * 100;
}

function measureExtended(sim) {
  const base = measureAging(sim);
  const elapsed = i => (i.responseAt ?? sim.clock) - i.arrivalTime;
  const reached = sim.incidents.filter(i => i.responseAt !== null);
  const high = sim.incidents.filter(i => i.priority === 'HIGH');
  const reachedHigh = high.filter(i => i.responseAt !== null);
  const medium = sim.incidents.filter(i => i.priority === 'MEDIUM');
  const reachedMedium = medium.filter(i => i.responseAt !== null);

  return {
    ...base,
    enRouteAtCutoff: base.notReached - base.unassigned,
    maxReachedResponseMinutes: reached.length ? Math.max(...reached.map(elapsed)) : null,
    highResponseMinutes: mean(reachedHigh.map(elapsed)),
    mediumResponseMinutes: mean(reachedMedium.map(elapsed)),
    highTotal: high.length,
    highResponded: reachedHigh.length,
    mediumTotal: medium.length,
    mediumResponded: reachedMedium.length,
    overallCoverage: ratio(base.responded, base.total),
    criticalCoverage: ratio(base.criticalResponded, base.criticalTotal),
    highCoverage: ratio(reachedHigh.length, high.length),
    mediumCoverage: ratio(reachedMedium.length, medium.length),
    lowCoverage: ratio(base.lowResponded, base.lowTotal)
  };
}

function runConfiguredSimulation(input, config) {
  const aging = agingOptions({
    enabled: config.agingEnabled,
    safeguards: config.safeguards,
    factor: config.agingFactor,
    nonCriticalWeightCap: config.nonCriticalWeightCap,
    maxCriticalDelayIncrease: config.maxCriticalDelayIncrease,
    maxDisplacements: config.maxDisplacements
  });
  const priorityWeights = priorityWeightsOptions(config.priorityWeights);
  const sim = new Simulation({
    ...input,
    strategy: 'dynamic',
    averageSpeed: DEFAULT_AVERAGE_SPEED,
    switchingPenalty: config.switchingPenalty,
    logEvents: false,
    aging,
    priorityWeights
  });
  sim.advanceTo(input.horizon);
  return { aging, priorityWeights, metrics: measureExtended(sim) };
}

function configMetadataColumns(config) {
  return {
    agingEnabled: config.agingEnabled,
    safeguards: config.safeguards,
    agingFactor: config.agingFactor,
    switchingPenalty: config.switchingPenalty,
    maxDisplacements: config.maxDisplacements,
    maxCriticalDelayIncrease: config.maxCriticalDelayIncrease,
    nonCriticalWeightCap: config.nonCriticalWeightCap,
    weightCritical: config.priorityWeights.CRITICAL,
    weightHigh: config.priorityWeights.HIGH,
    weightMedium: config.priorityWeights.MEDIUM,
    weightLow: config.priorityWeights.LOW,
    priorityWeightsTuple: formatWeightsTuple(config.priorityWeights)
  };
}

const SUMMARY_DIST_METRICS = [
  'weightedDelay',
  'averageResponseMinutes',
  'criticalResponseMinutes',
  'lowResponseMinutes',
  'maxWaitingMinutes',
  'maxReachedResponseMinutes',
  'reallocations',
  'utilisationPercent'
];

function summarizeRuns(selected, baselineRows, descriptor) {
  const first = selected[0];
  const distCols = {};
  for (const key of SUMMARY_DIST_METRICS) {
    const stats = distributionStats(selected.map(r => r[key]));
    distCols[key] = stats.mean;
    distCols[`${key}Sd`] = stats.sd;
    distCols[`${key}Median`] = stats.median;
    distCols[`${key}Iqr`] = stats.iqr;
  }

  const totalIncidents = selected.reduce((s, r) => s + r.total, 0);
  const totalResponded = selected.reduce((s, r) => s + r.responded, 0);
  const totalCritical = selected.reduce((s, r) => s + r.criticalTotal, 0);
  const totalCriticalResponded = selected.reduce((s, r) => s + r.criticalResponded, 0);
  const totalHigh = selected.reduce((s, r) => s + r.highTotal, 0);
  const totalHighResponded = selected.reduce((s, r) => s + r.highResponded, 0);
  const totalMedium = selected.reduce((s, r) => s + r.mediumTotal, 0);
  const totalMediumResponded = selected.reduce((s, r) => s + r.mediumResponded, 0);
  const totalLow = selected.reduce((s, r) => s + r.lowTotal, 0);
  const totalLowResponded = selected.reduce((s, r) => s + r.lowResponded, 0);

  const overallCoverage = ratio(totalResponded, totalIncidents);
  const criticalCoverage = ratio(totalCriticalResponded, totalCritical);
  const highCoverage = ratio(totalHighResponded, totalHigh);
  const mediumCoverage = ratio(totalMediumResponded, totalMedium);
  const lowCoverage = ratio(totalLowResponded, totalLow);

  const reachedMaxValues = selected.map(r => r.maxReachedResponseMinutes).filter(v => v !== null);
  const baseline = baselineRows ? summarizeCoreMeans(baselineRows) : null;

  return {
    ...descriptor,
    runs: selected.length,
    startSeed: first.seed,
    endSeed: selected[selected.length - 1].seed,
    horizonMinutes: first.horizonMinutes,
    fleetSize: first.fleetSize,
    averageSpeedKmh: first.averageSpeedKmh,
    ...configMetadataColumns(descriptor.config),
    ...distCols,
    highResponseMinutes: mean(selected.map(r => r.highResponseMinutes)),
    mediumResponseMinutes: mean(selected.map(r => r.mediumResponseMinutes)),
    overallMaxWaitingMinutes: Math.max(...selected.map(r => r.maxWaitingMinutes)),
    overallMaxReachedResponseMinutes: reachedMaxValues.length ? Math.max(...reachedMaxValues) : null,
    responseRuns: selected.filter(r => r.averageResponseMinutes !== null).length,
    criticalResponseRuns: selected.filter(r => r.criticalResponseMinutes !== null).length,
    highResponseRuns: selected.filter(r => r.highResponseMinutes !== null).length,
    mediumResponseRuns: selected.filter(r => r.mediumResponseMinutes !== null).length,
    lowResponseRuns: selected.filter(r => r.lowResponseMinutes !== null).length,
    maxReachedResponseRuns: reachedMaxValues.length,
    totalIncidents,
    totalResponded,
    totalCritical,
    totalCriticalResponded,
    totalHigh,
    totalHighResponded,
    totalMedium,
    totalMediumResponded,
    totalLow,
    totalLowResponded,
    overallCoverage,
    criticalCoverage,
    highCoverage,
    mediumCoverage,
    lowCoverage,
    meanUnassigned: mean(selected.map(r => r.unassigned)),
    meanEnRouteAtCutoff: mean(selected.map(r => r.enRouteAtCutoff)),
    meanNotReached: mean(selected.map(r => r.notReached)),
    meanCompleted: mean(selected.map(r => r.completed)),
    unreachedCritical: mean(selected.map(r => r.unreachedCritical)),
    unreachedHigh: mean(selected.map(r => r.unreachedHigh)),
    unreachedMedium: mean(selected.map(r => r.unreachedMedium)),
    unreachedLow: mean(selected.map(r => r.unreachedLow)),
    meanVoluntaryDisplacements: mean(selected.map(r => r.voluntaryDisplacements)),
    meanBreakdownDisplacements: mean(selected.map(r => r.breakdownDisplacements)),
    maxIncidentDisplacements: Math.max(...selected.map(r => r.maxIncidentDisplacements)),
    deltaWeightedDelay: baseline ? diff(distCols.weightedDelay, baseline.weightedDelay) : 0,
    pctWeightedDelayImprovement: baseline ? pctImprovement(baseline.weightedDelay, distCols.weightedDelay) : 0,
    deltaAverageResponseMinutes: baseline ? diff(distCols.averageResponseMinutes, baseline.averageResponseMinutes) : 0,
    deltaCriticalResponseMinutes: baseline ? diff(distCols.criticalResponseMinutes, baseline.criticalResponseMinutes) : 0,
    deltaLowResponseMinutes: baseline ? diff(distCols.lowResponseMinutes, baseline.lowResponseMinutes) : 0,
    deltaMaxWaitingMinutes: baseline ? diff(distCols.maxWaitingMinutes, baseline.maxWaitingMinutes) : 0,
    deltaReallocations: baseline ? diff(distCols.reallocations, baseline.reallocations) : 0,
    deltaOverallCoverage: baseline ? diff(overallCoverage, baseline.overallCoverage) : 0,
    deltaCriticalCoverage: baseline ? diff(criticalCoverage, baseline.criticalCoverage) : 0,
    deltaLowCoverage: baseline ? diff(lowCoverage, baseline.lowCoverage) : 0
  };
}

function summarizeCoreMeans(rows) {
  const totalIncidents = rows.reduce((s, r) => s + r.total, 0);
  const totalResponded = rows.reduce((s, r) => s + r.responded, 0);
  const totalCritical = rows.reduce((s, r) => s + r.criticalTotal, 0);
  const totalCriticalResponded = rows.reduce((s, r) => s + r.criticalResponded, 0);
  const totalLow = rows.reduce((s, r) => s + r.lowTotal, 0);
  const totalLowResponded = rows.reduce((s, r) => s + r.lowResponded, 0);
  return {
    weightedDelay: mean(rows.map(r => r.weightedDelay)),
    averageResponseMinutes: mean(rows.map(r => r.averageResponseMinutes)),
    criticalResponseMinutes: mean(rows.map(r => r.criticalResponseMinutes)),
    lowResponseMinutes: mean(rows.map(r => r.lowResponseMinutes)),
    maxWaitingMinutes: mean(rows.map(r => r.maxWaitingMinutes)),
    reallocations: mean(rows.map(r => r.reallocations)),
    overallCoverage: ratio(totalResponded, totalIncidents),
    criticalCoverage: ratio(totalCriticalResponded, totalCritical),
    lowCoverage: ratio(totalLowResponded, totalLow)
  };
}

function validateSeedRange(runs, startSeed) {
  if (!Number.isInteger(runs) || runs < 1 || runs > 500) {
    throw new RangeError('Runs must be an integer between 1 and 500.');
  }
  if (!Number.isInteger(startSeed) || startSeed < 0) {
    throw new RangeError('Start seed must be a non-negative integer.');
  }
}

function runSensitivityExperiments({ runs = DEFAULT_RUNS, startSeed = FIRST_SEED } = {}) {
  validateSeedRange(runs, startSeed);
  const startedAt = performance.now();
  const plan = buildSweepPlan();
  const detail = [];
  const rowsByScenarioAndConfig = new Map();

  for (const scenario of Object.keys(SCENARIOS)) {
    for (const unique of plan.uniqueConfigs) {
      rowsByScenarioAndConfig.set(`${scenario}::${unique.configId}`, []);
    }
    for (let seed = startSeed; seed < startSeed + runs; seed++) {
      const input = createScenario(scenario, seed);
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      for (const unique of plan.uniqueConfigs) {
        const { metrics } = runConfiguredSimulation(input, unique.config);
        const row = {
          scenario,
          seed,
          configId: unique.configId,
          isDefault: unique.isDefault,
          sweptParameter: unique.parameter,
          sweptValue: unique.valueLabel,
          inputHash,
          horizonMinutes: input.horizon,
          fleetSize: input.resources.length,
          averageSpeedKmh: DEFAULT_AVERAGE_SPEED,
          ...configMetadataColumns(unique.config),
          ...metrics
        };
        detail.push(row);
        rowsByScenarioAndConfig.get(`${scenario}::${unique.configId}`).push(row);
      }
    }
  }

  const summary = [];
  for (const entry of plan.entries) {
    for (const scenario of Object.keys(SCENARIOS)) {
      const selected = rowsByScenarioAndConfig.get(`${scenario}::${entry.configId}`);
      const baselineRows = rowsByScenarioAndConfig.get(`${scenario}::default`);
      const row = summarizeRuns(selected, entry.isDefault ? null : baselineRows, {
        parameter: entry.parameter,
        parameterLabel: entry.parameterLabel,
        unit: entry.unit,
        kind: entry.kind,
        settingValue: entry.settingValue,
        numericValue: entry.numericValue ?? '',
        scenario,
        configId: entry.configId,
        isDefault: entry.isDefault,
        reusedBaseline: entry.isDefault && entry.parameter !== SENSITIVITY_SWEEPS[0].parameter,
        config: entry.config
      });
      delete row.config;
      summary.push(row);
    }
  }

  return {
    detail,
    summary,
    runs,
    startSeed,
    uniqueConfigCount: plan.uniqueConfigs.length,
    sweepEntryCount: plan.entries.length,
    durationMs: Math.round(performance.now() - startedAt)
  };
}

function runAblationExperiments({ runs = DEFAULT_RUNS, startSeed = FIRST_SEED } = {}) {
  validateSeedRange(runs, startSeed);
  const startedAt = performance.now();
  const detail = [];
  const summary = [];

  for (const scenario of Object.keys(SCENARIOS)) {
    const byVariant = Object.fromEntries(Object.keys(ABLATION_VARIANTS).map(k => [k, []]));
    for (let seed = startSeed; seed < startSeed + runs; seed++) {
      const input = createScenario(scenario, seed);
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      for (const [variant, spec] of Object.entries(ABLATION_VARIANTS)) {
        const { metrics } = runConfiguredSimulation(input, spec.config);
        const row = {
          scenario,
          seed,
          variant,
          variantLabel: spec.label,
          reusedFrom: spec.reusedFrom,
          inputHash,
          horizonMinutes: input.horizon,
          fleetSize: input.resources.length,
          averageSpeedKmh: DEFAULT_AVERAGE_SPEED,
          ...configMetadataColumns(spec.config),
          ...metrics
        };
        detail.push(row);
        byVariant[variant].push(row);
      }
    }

    const baselineRows = byVariant.original;
    for (const [variant, spec] of Object.entries(ABLATION_VARIANTS)) {
      const row = summarizeRuns(byVariant[variant], variant === 'original' ? null : baselineRows, {
        scenario,
        variant,
        variantLabel: spec.label,
        reusedFrom: spec.reusedFrom,
        config: spec.config
      });
      delete row.config;
      summary.push(row);
    }
  }

  return {
    detail,
    summary,
    runs,
    startSeed,
    durationMs: Math.round(performance.now() - startedAt)
  };
}

function runValidationExperiments({
  runs = DEFAULT_RUNS,
  startSeed = VALIDATION_FIRST_SEED,
  candidates = [
    {
      candidateId: 'default',
      label: 'Default Safeguarded Aging (α=0.1, cap=9, P=5, d_max=2, c_tol=2)',
      selectionNote: 'Baseline safeguarded configuration.',
      config: { ...BASELINE_CONFIG }
    }
  ]
} = {}) {
  validateSeedRange(runs, startSeed);
  const startedAt = performance.now();
  const detail = [];
  const summary = [];

  for (const scenario of Object.keys(SCENARIOS)) {
    const byCandidate = Object.fromEntries(candidates.map(c => [c.candidateId, []]));
    for (let seed = startSeed; seed < startSeed + runs; seed++) {
      const input = createScenario(scenario, seed);
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      for (const candidate of candidates) {
        const { metrics } = runConfiguredSimulation(input, candidate.config);
        const row = {
          scenario,
          seed,
          candidateId: candidate.candidateId,
          label: candidate.label,
          inputHash,
          horizonMinutes: input.horizon,
          fleetSize: input.resources.length,
          averageSpeedKmh: DEFAULT_AVERAGE_SPEED,
          ...configMetadataColumns(candidate.config),
          ...metrics
        };
        detail.push(row);
        byCandidate[candidate.candidateId].push(row);
      }
    }

    const baselineRows = byCandidate[candidates[0].candidateId];
    for (const [index, candidate] of candidates.entries()) {
      const row = summarizeRuns(byCandidate[candidate.candidateId], index === 0 ? null : baselineRows, {
        scenario,
        candidateId: candidate.candidateId,
        label: candidate.label,
        selectionNote: candidate.selectionNote,
        config: candidate.config
      });
      delete row.config;
      summary.push(row);
    }
  }

  return {
    detail,
    summary,
    runs,
    startSeed,
    candidates: candidates.map(({ candidateId, label, selectionNote }) => ({ candidateId, label, selectionNote })),
    durationMs: Math.round(performance.now() - startedAt)
  };
}

// Select the top non-default sensitivity candidate by protecting critical coverage (>= default
// across every scenario) and maximizing mean relative weighted-delay improvement across scenarios.
function selectValidationCandidate(sensitivitySummary) {
  const byConfig = new Map();
  const defaultByScenario = new Map();
  for (const row of sensitivitySummary) {
    if (row.isDefault) {
      defaultByScenario.set(row.scenario, row);
      continue;
    }
    if (!byConfig.has(row.configId)) byConfig.set(row.configId, []);
    byConfig.get(row.configId).push(row);
  }

  let best = null;
  for (const [configId, rows] of byConfig.entries()) {
    const protectsCritical = rows.every(r => {
      const base = defaultByScenario.get(r.scenario);
      return r.totalCriticalResponded >= base.totalCriticalResponded;
    });
    if (!protectsCritical) continue;
    const meanPctGain = mean(rows.map(r => r.pctWeightedDelayImprovement));
    if (!best || meanPctGain > best.meanPctGain) {
      const sample = rows[0];
      best = {
        configId,
        meanPctGain,
        parameter: sample.parameter,
        settingValue: sample.settingValue,
        config: {
          agingEnabled: sample.agingEnabled,
          safeguards: sample.safeguards,
          agingFactor: sample.agingFactor,
          switchingPenalty: sample.switchingPenalty,
          maxDisplacements: sample.maxDisplacements,
          maxCriticalDelayIncrease: sample.maxCriticalDelayIncrease,
          nonCriticalWeightCap: sample.nonCriticalWeightCap,
          priorityWeights: priorityWeightsOptions({
            CRITICAL: sample.weightCritical,
            HIGH: sample.weightHigh,
            MEDIUM: sample.weightMedium,
            LOW: sample.weightLow
          })
        }
      };
    }
  }

  const candidates = [
    {
      candidateId: 'default',
      label: 'Default Safeguarded Aging',
      selectionNote: 'Baseline safeguarded defaults.',
      config: { ...BASELINE_CONFIG }
    }
  ];
  if (best && best.meanPctGain > 0) {
    candidates.push({
      candidateId: best.configId,
      label: `Candidate: ${best.parameter} = ${best.settingValue}`,
      selectionNote: `Selected on training seeds (1001-1030): non-inferior critical coverage across all 4 scenarios and highest mean weighted-delay reduction (${best.meanPctGain.toFixed(2)}%). Single-factor sweep does not explore multi-parameter interactions.`,
      config: best.config
    });
  }
  return candidates;
}

function buildManifest({ sensitivity, ablation, validation }) {
  return {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    horizonMinutes: 90,
    averageSpeedKmh: DEFAULT_AVERAGE_SPEED,
    referencePriorityWeights: PRIORITY_WEIGHTS,
    baselineDefaults: {
      ...BASELINE_CONFIG,
      priorityWeights: formatWeightsTuple(BASELINE_CONFIG.priorityWeights)
    },
    seedRanges: {
      sensitivity: { startSeed: sensitivity.startSeed, runs: sensitivity.runs, endSeed: sensitivity.startSeed + sensitivity.runs - 1 },
      ablation: { startSeed: ablation.startSeed, runs: ablation.runs, endSeed: ablation.startSeed + ablation.runs - 1 },
      validation: validation
        ? { startSeed: validation.startSeed, runs: validation.runs, endSeed: validation.startSeed + validation.runs - 1 }
        : null
    },
    counts: {
      sensitivitySweepEntries: sensitivity.sweepEntryCount,
      sensitivityUniqueConfigs: sensitivity.uniqueConfigCount,
      sensitivityExecutedRuns: sensitivity.detail.length,
      sensitivitySummaryRows: sensitivity.summary.length,
      ablationExecutedRuns: ablation.detail.length,
      ablationNewRuns: ablation.detail.filter(r => r.reusedFrom === 'new').length,
      ablationMatchedBaselineRuns: ablation.detail.filter(r => r.reusedFrom !== 'new').length,
      ablationSummaryRows: ablation.summary.length,
      validationExecutedRuns: validation ? validation.detail.length : 0,
      validationSummaryRows: validation ? validation.summary.length : 0
    },
    deduplicationNote: `Six parameter sweeps define ${sensitivity.sweepEntryCount} parameter-setting entries (including 6 references to the shared safeguarded default). Deduplicating the shared default yields ${sensitivity.uniqueConfigCount} unique configurations × ${Object.keys(SCENARIOS).length} scenarios × ${sensitivity.runs} seeds = ${sensitivity.detail.length} executed runs, while summary retains all ${sensitivity.summary.length} sweep-scenario rows with baseline references.`,
    sweeps: SENSITIVITY_SWEEPS.map(s => ({
      parameter: s.parameter,
      label: s.label,
      unit: s.unit,
      kind: s.kind,
      defaultValue: s.defaultValue,
      values: s.values.map(v => (s.formatValue ? s.formatValue(v) : v)),
      excluded: s.excluded
    })),
    ablationVariants: Object.entries(ABLATION_VARIANTS).map(([id, spec]) => ({
      variant: id,
      label: spec.label,
      reusedFrom: spec.reusedFrom
    })),
    validationCandidates: validation?.candidates ?? [],
    runtimeMs: {
      sensitivity: sensitivity.durationMs,
      ablation: ablation.durationMs,
      validation: validation?.durationMs ?? 0
    },
    metricConventions: {
      weightedDelay: 'Always evaluated at cutoff using reference medical weights (10, 5, 3, 1), including elapsed waiting time of unreached incidents; switching penalty is excluded.',
      reachedOnlyMetrics: 'averageResponseMinutes, criticalResponseMinutes, highResponseMinutes, mediumResponseMinutes, lowResponseMinutes, and maxReachedResponseMinutes average/max over incidents with responseAt !== null. Missing categories are stored as null/blank, never zero.',
      horizonCensoredWait: 'maxWaitingMinutes is the per-run maximum of (responseAt ?? horizon) - arrivalTime across all incidents; overallMaxWaitingMinutes is the single largest wait across all runs in the group.',
      diversions: 'voluntaryDisplacements counts voluntary en-route diversions away from an incident (per-incident maxDisplacements limit applies here). Forced breakdown displacements are tracked separately.',
      cutoffCounts: 'unassigned counts PENDING incidents at cutoff; enRouteAtCutoff counts ASSIGNED en-route incidents at cutoff; notReached = unassigned + enRouteAtCutoff.',
      pctImprovement: '(baseline - candidate) / baseline * 100 for lower-is-better metrics (null if baseline is 0 or missing).'
    },
    outputs: {
      sensitivityRuns: 'results/sensitivity-runs.csv',
      sensitivitySummary: 'results/sensitivity-summary.csv',
      ablationRuns: 'results/ablation-runs.csv',
      ablationSummary: 'results/ablation-summary.csv',
      validationRuns: validation ? 'results/validation-runs.csv' : null,
      validationSummary: validation ? 'results/validation-summary.csv' : null,
      manifest: 'results/experiment-manifest.json'
    }
  };
}

function writeAllExperimentOutputs({
  runs = DEFAULT_RUNS,
  startSeed = FIRST_SEED,
  validationRuns = DEFAULT_RUNS,
  validationStartSeed = VALIDATION_FIRST_SEED,
  includeValidation = true,
  outDir = path.join(__dirname, '..', 'results')
} = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const sensitivity = runSensitivityExperiments({ runs, startSeed });
  const ablation = runAblationExperiments({ runs, startSeed });
  let validation = null;
  if (includeValidation) {
    const candidates = selectValidationCandidate(sensitivity.summary);
    validation = runValidationExperiments({ runs: validationRuns, startSeed: validationStartSeed, candidates });
  }
  const manifest = buildManifest({ sensitivity, ablation, validation });

  fs.writeFileSync(path.join(outDir, 'sensitivity-runs.csv'), toCSV(sensitivity.detail));
  fs.writeFileSync(path.join(outDir, 'sensitivity-summary.csv'), toCSV(sensitivity.summary));
  fs.writeFileSync(path.join(outDir, 'ablation-runs.csv'), toCSV(ablation.detail));
  fs.writeFileSync(path.join(outDir, 'ablation-summary.csv'), toCSV(ablation.summary));
  if (validation) {
    fs.writeFileSync(path.join(outDir, 'validation-runs.csv'), toCSV(validation.detail));
    fs.writeFileSync(path.join(outDir, 'validation-summary.csv'), toCSV(validation.summary));
  }
  fs.writeFileSync(path.join(outDir, 'experiment-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  return { sensitivity, ablation, validation, manifest };
}

if (require.main === module) {
  const runs = process.argv[2] === undefined ? DEFAULT_RUNS : Number(process.argv[2]);
  const startSeed = process.argv[3] === undefined ? FIRST_SEED : Number(process.argv[3]);
  const { sensitivity, ablation, validation } = writeAllExperimentOutputs({ runs, startSeed });
  console.log(
    `Sensitivity: ${sensitivity.detail.length} unique runs (${sensitivity.uniqueConfigCount} configs), ` +
    `${sensitivity.summary.length} summary rows in ${sensitivity.durationMs} ms.`
  );
  console.log(
    `Ablation: ${ablation.detail.length} paired runs (${ablation.summary.length} summary rows) in ${ablation.durationMs} ms.`
  );
  if (validation) {
    console.log(
      `Held-out validation (seeds ${validation.startSeed}-${validation.startSeed + validation.runs - 1}): ` +
      `${validation.detail.length} runs across ${validation.candidates.length} candidate(s) in ${validation.durationMs} ms.`
    );
  }
}

module.exports = {
  BASELINE_CONFIG,
  SENSITIVITY_SWEEPS,
  ABLATION_VARIANTS,
  VALIDATION_FIRST_SEED,
  buildSweepPlan,
  measureExtended,
  runSensitivityExperiments,
  runAblationExperiments,
  runValidationExperiments,
  selectValidationCandidate,
  writeAllExperimentOutputs
};

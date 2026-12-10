const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Simulation, STRATEGIES, DEFAULT_AVERAGE_SPEED } = require('./simulation/simulation');
const { DEFAULT_SWITCHING_PENALTY, PRIORITY_WEIGHTS } = require('./simulation/reallocation');
const { schedulingWeight } = require('./simulation/aging');
const {
  BOUNDS, CENTER, MANUAL_BOUNDS, SCENARIOS, SCENARIO_DESCRIPTIONS, MANUAL_PRESETS,
  createScenario, createManualScenario, createGuidedScenario, createStarvationScenario
} = require('./simulation/scenarios');
const { runExperiments, toCSV, METRICS } = require('./simulation/experiments');
const { runAgingExperiments, AGING_VARIANTS, AGING_METRICS } = require('./simulation/aging-experiments');
const { ABLATION_VARIANTS, SENSITIVITY_SWEEPS } = require('./simulation/sensitivity-experiments');
const { StarvationDemo } = require('./simulation/starvation-demo');

const ASSETS = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
  '/dispatch-map.js': ['dispatch-map.js', 'text/javascript; charset=utf-8'],
  '/analytics': ['analytics.html', 'text/html; charset=utf-8'],
  '/analytics.html': ['analytics.html', 'text/html; charset=utf-8'],
  '/analytics.js': ['analytics.js', 'text/javascript; charset=utf-8'],
  '/analytics.css': ['analytics.css', 'text/css; charset=utf-8'],
  '/vendor/leaflet/leaflet.js': ['vendor/leaflet/leaflet.js', 'text/javascript; charset=utf-8'],
  '/vendor/leaflet/leaflet.css': ['vendor/leaflet/leaflet.css', 'text/css; charset=utf-8'],
  '/vendor/leaflet/LICENSE.txt': ['vendor/leaflet/LICENSE.txt', 'text/plain; charset=utf-8'],
  ...Object.fromEntries(
    ['layers.png', 'layers-2x.png', 'marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']
      .map(name => ['/vendor/leaflet/images/' + name, ['vendor/leaflet/images/' + name, 'image/png']])
  )
};
const DEMO_SEED = 1001;
const TICK_MS = 100;
const ANALYTICS_DOWNLOADS = Object.freeze({
  'experiment-summary.csv': 'text/csv; charset=utf-8',
  'experiment-runs.csv': 'text/csv; charset=utf-8',
  'aging-comparison-summary.csv': 'text/csv; charset=utf-8',
  'aging-comparison-runs.csv': 'text/csv; charset=utf-8',
  'ablation-summary.csv': 'text/csv; charset=utf-8',
  'ablation-runs.csv': 'text/csv; charset=utf-8',
  'sensitivity-summary.csv': 'text/csv; charset=utf-8',
  'sensitivity-runs.csv': 'text/csv; charset=utf-8',
  'validation-summary.csv': 'text/csv; charset=utf-8',
  'validation-runs.csv': 'text/csv; charset=utf-8',
  'experiment-manifest.json': 'application/json; charset=utf-8'
});

function parseCsvCell(raw) {
  if (raw === '') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const num = Number(raw);
  return Number.isFinite(num) && raw.trim() !== '' ? num : raw;
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (row.length || field !== '') {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (row.length || field !== '') {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];
  const [header, ...body] = rows;
  return body.map(r => Object.fromEntries(header.map((col, idx) => [col, parseCsvCell(r[idx] ?? '')])));
}

function loadCsvDataset(resultsDir, filename, command) {
  const filePath = path.join(resultsDir, filename);
  if (!fs.existsSync(filePath)) {
    return { available: false, file: filename, command, rows: [] };
  }
  return { available: true, file: filename, command, rows: parseCSV(fs.readFileSync(filePath, 'utf8')) };
}

function loadJsonFile(resultsDir, filename) {
  const filePath = path.join(resultsDir, filename);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new RangeError('Request is too large.');
  }
  const payload = JSON.parse(body);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new RangeError('Expected a command object.');
  }
  return payload;
}

function checkNumber(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}.`);
  }
}

function createServer({ resultsDir = path.join(__dirname, 'results') } = {}) {
  const scenarioDetails = Object.fromEntries(Object.keys(SCENARIOS).map(name => {
    const config = createScenario(name, DEMO_SEED);
    return [name, {
      description: SCENARIO_DESCRIPTIONS[name],
      generatedIncidents: config.events.filter(event => event.type === 'incident').length,
      fleetSize: config.resources.length
    }];
  }));
  let simulation;
  let scenario;
  let scenarioInfo;
  let manualScenario = 'custom';
  let horizon;
  let mode;
  let simulationMode = 'manual';
  let guided = null;
  let presentation = null;
  let presentationRun = 0;
  let speed = 1;
  let manualId;
  let lastTick = performance.now();
  let experiments;
  let agingExperiments;

  function reset({
    scenario: name, simulationMode: kind = name === undefined ? simulationMode : 'automatic',
    manualScenario: selectedManualScenario,
    strategy = 'dynamic',
    averageSpeed = DEFAULT_AVERAGE_SPEED, switchingPenalty = DEFAULT_SWITCHING_PENALTY, aging = {}
  } = {}) {
    checkNumber(averageSpeed, 5, 120, 'Average ambulance speed');
    checkNumber(switchingPenalty, 0, 1000, 'Switching penalty');
    if (!['manual', 'automatic'].includes(kind)) throw new RangeError('Choose a simulation mode.');
    const selected = name ?? scenario ?? 'critical';
    const manualSelection = selectedManualScenario ?? manualScenario;
    if (!Object.hasOwn(MANUAL_PRESETS, manualSelection)) throw new RangeError('Choose a manual demonstration preset.');
    const config = kind === 'automatic' ? createScenario(selected, DEMO_SEED) : createManualScenario(manualSelection);
    simulation = new Simulation({ ...config, strategy, averageSpeed, switchingPenalty, aging });
    simulationMode = kind;
    scenario = kind === 'automatic' ? selected : null;
    manualScenario = manualSelection;
    scenarioInfo = kind === 'automatic' ? scenarioDetails[selected] : null;
    guided = null;
    presentation = null;
    horizon = config.horizon;
    mode = 'ready';
    manualId = 0;
  }

  function tick() {
    const now = performance.now();
    if (presentation?.playback) {
      presentation.advancePlayback((now - lastTick) / 1000);
      if (!presentation.playback) mode = 'paused';
    } else if (mode === 'running') {
      const guidePause = guided?.phase === 'setup';
      const limit = guidePause ? guided.criticalAt : horizon;
      const tickSpeed = guidePause ? 0.5 : speed;
      simulation.advanceTo(Math.min(limit, simulation.clock + (now - lastTick) * tickSpeed / 1000));
      if (guidePause && simulation.clock === limit) {
        guided.phase = 'review';
        mode = 'paused';
      } else if (simulation.clock >= horizon) {
        mode = 'finished';
      }
    }
    lastTick = now;
  }

  function state() {
    const { clock, resources, incidents, strategy, averageSpeed, switchingPenalty, lastDecision, log } =
      presentation?.viewSimulation() ?? simulation;
    return {
      mode, simulationMode, guided: presentation ? { ...presentation.snapshot(), runId: presentationRun } : guided,
      clock, horizon, speed, scenario, scenarioInfo, manualScenario,
      strategy, averageSpeed, switchingPenalty, lastDecision, aging: simulation.aging,
      resources, incidents: simulation.aging.enabled
        ? incidents.map(i => ({ ...i, scheduling: schedulingWeight(i, clock, simulation.aging) })) : incidents,
      log: log.slice(-80),
      config: {
        strategies: STRATEGIES, scenarios: SCENARIOS, scenarioDetails, manualPresets: MANUAL_PRESETS,
        center: CENTER, bounds: BOUNDS,
        manualBounds: MANUAL_BOUNDS, priorityWeights: PRIORITY_WEIGHTS
      }
    };
  }

  function requireManualControl() {
    if (simulationMode !== 'manual') throw new RangeError('Switch to Manual Demo Mode to inject events.');
    if (guided?.phase === 'setup') throw new RangeError('Wait for the guided critical incident.');
    if (mode === 'finished') throw new RangeError('Reset to start a new run.');
  }

  function command(body) {
    tick();
    if (presentation && !['starvation-start', 'starvation-next', 'starvation-play', 'starvation-replay',
      'starvation-restart', 'starvation-exit', 'reset'].includes(body.action)) {
      throw new RangeError('Use Next Event or exit the guided demo to restore ordinary manual controls.');
    }
    switch (body.action) {
      case 'reset':
        reset(body);
        break;
      case 'guided': {
        if (simulationMode !== 'manual') throw new RangeError('The guided demo is available in Manual Demo Mode.');
        const config = createGuidedScenario();
        simulation = new Simulation({ ...config, strategy: 'dynamic' });
        scenario = null;
        manualScenario = 'custom';
        horizon = config.horizon;
        guided = { phase: 'setup', criticalAt: config.criticalAt };
        manualId = 0;
        mode = 'running';
        break;
      }
      case 'starvation-demo': {
        if (simulationMode !== 'manual') throw new RangeError('The starvation demo requires Manual Demo Mode.');
        if (typeof body.enabled !== 'boolean') throw new RangeError('Choose a starvation demo policy.');
        const config = createStarvationScenario();
        simulation = new Simulation({ ...config, aging: { enabled: body.enabled } });
        simulation.advanceTo(config.reviewAt);
        scenario = null;
        scenarioInfo = null;
        manualScenario = 'custom';
        horizon = config.horizon;
        guided = { kind: 'starvation', phase: 'review', enabled: body.enabled, reviewAt: config.reviewAt };
        manualId = 0;
        mode = 'paused';
        break;
      }
      case 'starvation-start':
      case 'starvation-replay':
      case 'starvation-restart': {
        if (simulationMode !== 'manual') throw new RangeError('The starvation demo requires Manual Demo Mode.');
        if (body.action !== 'starvation-start' && !presentation) throw new RangeError('Start the guided demo first.');
        const example = body.action === 'starvation-start' ? body.example ?? 'weight' : presentation.example;
        const variant = body.action === 'starvation-restart' ? presentation.variant : body.variant ?? 'original';
        const next = new StarvationDemo(example, variant);
        presentation = next;
        presentationRun++;
        simulation = next.simulation;
        scenario = null;
        scenarioInfo = null;
        manualScenario = 'custom';
        horizon = next.input.horizon;
        guided = null;
        manualId = 0;
        mode = 'paused';
        break;
      }
      case 'starvation-next':
        if (!presentation) throw new RangeError('Start the guided demo first.');
        presentation.next();
        mode = 'paused';
        break;
      case 'starvation-play':
        if (!presentation) throw new RangeError('Start the guided demo first.');
        presentation.play();
        mode = 'running';
        break;
      case 'starvation-exit':
        if (!presentation) throw new RangeError('No guided starvation demo is active.');
        reset({ simulationMode: 'manual', manualScenario: 'custom' });
        break;
      case 'start':
      case 'resume': {
        const requiredMode = body.action === 'start' ? 'ready' : 'paused';
        if (mode !== requiredMode) throw new RangeError(`Cannot ${body.action} in ${mode} mode.`);
        if (guided?.phase === 'review') guided.phase = 'follow-through';
        mode = 'running';
        break;
      }
      case 'pause':
        if (mode !== 'running') throw new RangeError('Simulation is currently stopped.');
        mode = 'paused';
        break;
      case 'speed':
        checkNumber(body.speed, 0.25, 30, 'Playback speed');
        speed = body.speed;
        break;
      case 'incident':
        requireManualControl();
        if (!['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(body.priority)) throw new RangeError('Choose an incident priority.');
        checkNumber(body.latitude, MANUAL_BOUNDS.minLatitude, MANUAL_BOUNDS.maxLatitude, 'Latitude');
        checkNumber(body.longitude, MANUAL_BOUNDS.minLongitude, MANUAL_BOUNDS.maxLongitude, 'Longitude');
        checkNumber(body.serviceDuration, 1, 60, 'Service duration');
        simulation.addIncident({
          id: `MAN-${String(++manualId).padStart(3, '0')}`, priority: body.priority,
          latitude: body.latitude, longitude: body.longitude, serviceDuration: body.serviceDuration
        });
        break;
      case 'availability':
        requireManualControl();
        if (typeof body.available !== 'boolean') throw new RangeError('Choose an ambulance action.');
        simulation.changeAvailability(body.resourceId, body.available);
        break;
      default:
        throw new RangeError('Unknown simulation command.');
    }
    return state();
  }

  reset();
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  const server = http.createServer(async (req, res) => {
    try {
      const route = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && Object.hasOwn(ASSETS, route)) {
        const [filename, contentType] = ASSETS[route];
        const content = fs.readFileSync(path.join(__dirname, filename));
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
        return res.end(content);
      }
      if (req.method === 'GET' && route === '/api/state') {
        return json(res, 200, state());
      }
      if (req.method === 'POST' && route === '/api/command') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
          return json(res, 415, { error: 'Use application/json.' });
        }
        return json(res, 200, command(await readJson(req)));
      }
      if (req.method === 'GET' &&
          ['/api/aging-experiments', '/api/aging-experiments/summary.csv', '/api/aging-experiments/runs.csv'].includes(route)) {
        agingExperiments ??= runAgingExperiments();
        if (route === '/api/aging-experiments') {
          const { summary, runs, firstSeed, aging } = agingExperiments;
          return json(res, 200, { summary, runs, firstSeed, aging, scenarios: SCENARIOS,
            strategies: AGING_VARIANTS, metrics: AGING_METRICS });
        }
        const summaryFile = route.endsWith('/summary.csv');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="aging-comparison-${summaryFile ? 'summary' : 'runs'}.csv"`
        });
        return res.end(toCSV(summaryFile ? agingExperiments.summary : agingExperiments.detail));
      }
      if (req.method === 'GET' &&
          ['/api/experiments', '/api/experiments/summary.csv', '/api/experiments/runs.csv'].includes(route)) {
        experiments ??= runExperiments();
        if (route === '/api/experiments') {
          const { summary, runs, firstSeed } = experiments;
          return json(res, 200, { summary, runs, firstSeed, scenarios: SCENARIOS, strategies: STRATEGIES, metrics: METRICS });
        }
        const summaryFile = route.endsWith('/summary.csv');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="experiment-${summaryFile ? 'summary' : 'runs'}.csv"`
        });
        return res.end(toCSV(summaryFile ? experiments.summary : experiments.detail));
      }
      if (req.method === 'GET' && route === '/api/analytics') {
        const baseline = loadCsvDataset(resultsDir, 'experiment-summary.csv', 'npm run experiment');
        const ablation = loadCsvDataset(resultsDir, 'ablation-summary.csv', 'npm run experiment:sensitivity');
        const sensitivity = loadCsvDataset(resultsDir, 'sensitivity-summary.csv', 'npm run experiment:sensitivity');
        const validation = loadCsvDataset(resultsDir, 'validation-summary.csv', 'npm run experiment:sensitivity');
        const manifest = loadJsonFile(resultsDir, 'experiment-manifest.json');
        return json(res, 200, {
          scenarios: SCENARIOS,
          scenarioDescriptions: SCENARIO_DESCRIPTIONS,
          strategies: STRATEGIES,
          ablationVariants: Object.fromEntries(Object.entries(ABLATION_VARIANTS).map(([k, v]) => [k, v.label])),
          sweeps: SENSITIVITY_SWEEPS.map(s => ({
            parameter: s.parameter,
            label: s.label,
            unit: s.unit,
            kind: s.kind,
            defaultValue: s.defaultValue,
            excluded: s.excluded
          })),
          datasets: { baseline, ablation, sensitivity, validation },
          manifest,
          filesAvailable: Object.fromEntries(
            Object.keys(ANALYTICS_DOWNLOADS).map(name => [name, fs.existsSync(path.join(resultsDir, name))])
          )
        });
      }
      if (req.method === 'GET' && route.startsWith('/api/analytics/download/')) {
        const filename = route.slice('/api/analytics/download/'.length);
        if (!Object.hasOwn(ANALYTICS_DOWNLOADS, filename)) {
          return json(res, 404, { error: 'Unknown experiment file.' });
        }
        const filePath = path.join(resultsDir, filename);
        if (!fs.existsSync(filePath)) {
          return json(res, 404, { error: `${filename} has not been generated yet. Run npm run experiment:sensitivity.` });
        }
        res.writeHead(200, {
          'Content-Type': ANALYTICS_DOWNLOADS[filename],
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store'
        });
        return res.end(fs.readFileSync(filePath));
      }
      return json(res, 404, { error: 'Endpoint not found.' });
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return json(res, 400, { error: error.message });
      console.error(error);
      return json(res, 500, { error: 'Simulation server error.' });
    }
  });
  server.on('close', () => clearInterval(timer));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  createServer().listen(port, host, () => console.log(`Simulation dashboard at http://${host}:${port}`));
}

module.exports = { createServer };

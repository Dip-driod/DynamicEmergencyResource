const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Simulation, STRATEGIES, DEFAULT_AVERAGE_SPEED } = require('./simulation/simulation');
const { DEFAULT_SWITCHING_PENALTY, PRIORITY_WEIGHTS } = require('./simulation/reallocation');
const {
  BOUNDS, CENTER, MANUAL_BOUNDS, SCENARIOS, SCENARIO_DESCRIPTIONS, MANUAL_PRESETS,
  createScenario, createManualScenario, createGuidedScenario
} = require('./simulation/scenarios');
const { runExperiments, toCSV, METRICS } = require('./simulation/experiments');

const ASSETS = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
  '/dispatch-map.js': ['dispatch-map.js', 'text/javascript; charset=utf-8'],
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

function createServer() {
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
  let speed = 1;
  let manualId;
  let lastTick = performance.now();
  let experiments;

  function reset({
    scenario: name, simulationMode: kind = name === undefined ? simulationMode : 'automatic',
    manualScenario: selectedManualScenario,
    strategy = 'dynamic',
    averageSpeed = DEFAULT_AVERAGE_SPEED, switchingPenalty = DEFAULT_SWITCHING_PENALTY
  } = {}) {
    checkNumber(averageSpeed, 5, 120, 'Average ambulance speed');
    checkNumber(switchingPenalty, 0, 1000, 'Switching penalty');
    if (!['manual', 'automatic'].includes(kind)) throw new RangeError('Choose a simulation mode.');
    const selected = name ?? scenario ?? 'critical';
    const manualSelection = selectedManualScenario ?? manualScenario;
    if (!Object.hasOwn(MANUAL_PRESETS, manualSelection)) throw new RangeError('Choose a manual demonstration preset.');
    const config = kind === 'automatic' ? createScenario(selected, DEMO_SEED) : createManualScenario(manualSelection);
    simulation = new Simulation({ ...config, strategy, averageSpeed, switchingPenalty });
    simulationMode = kind;
    scenario = kind === 'automatic' ? selected : null;
    manualScenario = manualSelection;
    scenarioInfo = kind === 'automatic' ? scenarioDetails[selected] : null;
    guided = null;
    horizon = config.horizon;
    mode = 'ready';
    manualId = 0;
  }

  function tick() {
    const now = performance.now();
    if (mode === 'running') {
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
    const { clock, resources, incidents, strategy, averageSpeed, switchingPenalty, lastDecision, log } = simulation;
    return {
      mode, simulationMode, guided, clock, horizon, speed, scenario, scenarioInfo, manualScenario,
      strategy, averageSpeed, switchingPenalty, lastDecision,
      resources, incidents, log: log.slice(-80),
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

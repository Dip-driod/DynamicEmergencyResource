const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Simulation } = require('../simulation/simulation');
const { CENTER, createGuidedScenario } = require('../simulation/scenarios');
const { PRIORITY_WEIGHTS } = require('../simulation/reallocation');

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.style = {};
  }

  setAttribute(name, value) { this[name] = String(value); }
  addEventListener() {}
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get rows() { return this.children; }
  insertRow() {
    const row = new Element();
    this.append(row);
    return row;
  }
  insertCell() { return this.insertRow(); }
}

function readScript(name) {
  return fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
}

test('dashboard renders counts, incident rows and latest cost from engine snapshots', () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: get, createElement: () => new Element(), createTextNode: text => text }
  });
  // Leave event wiring to the browser. Exercise the rendering entry points.
  const source = readScript('dashboard.js');
  vm.runInContext(source.slice(0, source.indexOf('for (const [id, action]')), context);

  const sim = new Simulation({ resources: [{ id: 'AMB-1', latitude: 26.15, longitude: 91.75 }] });
  sim.addIncident({ id: 'low', priority: 'LOW', latitude: 26.15, longitude: 91.81 });
  sim.advanceTo(1);
  sim.addIncident({ id: 'critical', priority: 'CRITICAL', latitude: 26.15, longitude: 91.77 });
  context.state = {
    ...sim, mode: 'paused', horizon: 90, scenario: 'normal',
    config: { scenarios: { normal: 'Normal' }, strategies: { dynamic: 'Dynamic' } }
  };
  vm.runInContext('renderSummary(state); renderIncidentTable(state); renderDecision(state); renderLog(state.log);', context);
  assert.equal(get('unassignedIncidents').textContent, 1);
  assert.equal(get('availableAmbulances').textContent, 0);
  assert.equal(get('busyAmbulances').textContent, 1);
  assert.equal(get('incidentTableBody').rows[0].children[0].textContent, 'critical');
  assert.equal(get('clock').textContent, '1.00 / 90 min');
  assert.equal(get('stayCost').textContent, sim.lastDecision.stayCost.toFixed(2));
  assert.equal(get('switchCost').textContent, sim.lastDecision.switchCost.toFixed(2));
  assert.ok(get('eventLog').children.some(row => row.children.some(child =>
    typeof child === 'string' && child.includes('Divert an en-route ambulance'))));
});

test('dashboard separates mode controls and explains the guided math', () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: get, createElement: () => new Element() }
  });
  const source = readScript('dashboard.js');
  vm.runInContext(source.slice(0, source.indexOf('for (const [id, action]')), context);
  const config = createGuidedScenario();
  const sim = new Simulation(config);
  sim.advanceTo(config.criticalAt);
  context.state = {
    ...sim, simulationMode: 'manual', guided: { phase: 'review' }, mode: 'paused',
    config: { priorityWeights: PRIORITY_WEIGHTS }
  };
  vm.runInContext('renderMode(state); renderDecision(state);', context);
  assert.equal(get('manualMode')['aria-pressed'], 'true');
  assert.equal(get('scenarioSetting').hidden, true);
  assert.equal(get('evaluation').hidden, true);
  assert.equal(get('incidentForm').hidden, false);
  assert.equal(get('guideDecisionLink').hidden, false);
  assert.match(get('guideStatus').textContent, /AMB-101 diverted/);
  assert.match(get('decision').textContent, /first call returns to the queue/);
  assert.match(get('candidateExplanation').textContent, /AMB-101/);
  assert.match(get('allocationMath').textContent, /÷ 35 km\/h × 60/);
  assert.equal(get('costBreakdown').open, true);
  assert.equal(get('costRows').rows.length, 4);
  assert.ok(get('costRows').rows.every(row => row.children.length === 7));
  const criticalRow = get('costRows').rows.find(row => row.children[0].textContent.includes('GUIDE-004'));
  const criticalForecast = sim.lastDecision.forecasts.stay.find(row => row.incidentId === 'GUIDE-004');
  assert.equal(criticalRow.children[3].textContent, criticalForecast.responseTime.toFixed(2));
  assert.equal(criticalRow.children[4].textContent, (criticalForecast.responseTime * 10).toFixed(2));
  assert.match(get('costMath').textContent, /41.34 \+ 5.00 penalty = 46.34/);

  context.state = { simulationMode: 'automatic', guided: null };
  vm.runInContext('renderMode(state);', context);
  assert.equal(get('automaticMode')['aria-pressed'], 'true');
  assert.equal(get('guidedPanel').hidden, true);
  assert.equal(get('incidentForm').hidden, true);
  assert.equal(get('availabilityHeading').hidden, true);
  assert.equal(get('scenarioSetting').hidden, false);
  assert.equal(get('evaluation').hidden, false);
});

test('map updates the same assignment line on movement, diversion and breakdown', () => {
  class Layer {
    constructor(points) { this.points = points; this.handlers = {}; }
    on(name, callback) { this.handlers[name] = callback; return this; }
    setView(point, zoom) { this.view = [point, zoom]; return this; }
    addTo() { return this; }
    bindTooltip() { return this; }
    setTooltipContent() { return this; }
    setStyle() { return this; }
    setLatLng(point) { this.points = point; return this; }
    setLatLngs(points) { this.points = points; return this; }
    invalidateSize() { return this; }
    getZoom() { return 12; }
    fitBounds(bounds) { this.fit = bounds; return this; }
    removeLayer(layer) { layer.removed = true; }
  }
  const lines = [];
  const circles = [];
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let map;
  let selected;
  const context = vm.createContext({
    CENTER,
    document: {
      getElementById: get, createElement: () => new Element(), addEventListener() {},
      querySelector: () => new Element()
    },
    window: { L: true },
    L: {
      map: () => (map = new Layer()), tileLayer: () => new Layer(), layerGroup: () => new Layer(),
      circleMarker: point => {
        const marker = new Layer(point);
        circles.push(marker);
        return marker;
      }, latLngBounds: points => points,
      polyline: points => {
        const line = new Layer(points);
        lines.push(line);
        return line;
      }
    }
  });
  context.select = (latitude, longitude) => { selected = [latitude, longitude]; };
  vm.runInContext(readScript('dispatch-map.js') + '\nconst render = createDispatchMap(CENTER, select);', context);

  const sim = new Simulation({ resources: [{ id: 'AMB-1', latitude: 26.15, longitude: 91.75 }] });
  context.state = sim;
  context.state.simulationMode = 'manual';
  context.state.mode = 'ready';
  const render = () => vm.runInContext('render(state);', context);
  render();
  map.handlers.click({ latlng: { lat: 40.7128, lng: -74.006 } });
  assert.equal(selected[0], 40.7128);
  assert.ok(Math.abs(selected[1] + 74.006) < 1e-10);
  assert.equal(circles[0].points[0], 40.7128);
  assert.ok(Math.abs(circles[0].points[1] + 74.006) < 1e-10);
  sim.addIncident({ id: 'low', priority: 'LOW', latitude: 26.15, longitude: 91.81 });
  render();
  assert.equal(lines[0].points[0][1], 91.75);
  assert.equal(lines[0].points[1][1], 91.81);
  sim.advanceTo(1);
  render();
  assert.equal(lines[0].points[0][1], sim.resources[0].longitude);
  assert.ok(lines[0].points[0][1] > 91.75);
  sim.addIncident({ id: 'critical', priority: 'CRITICAL', latitude: 26.15, longitude: 91.77 });
  render();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].points[1][1], 91.77);
  sim.changeAvailability('AMB-1', false);
  render();
  assert.equal(lines[0].removed, true);
});

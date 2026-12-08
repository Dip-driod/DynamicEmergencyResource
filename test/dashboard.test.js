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

test('presentation renders real focus metrics, distinct reasons, a compact final comparison and restored manual controls', () => {
  const { StarvationDemo } = require('../simulation/starvation-demo');
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const context = vm.createContext({ document: { getElementById: get, createElement: () => new Element() } });
  const source = readScript('dashboard.js');
  vm.runInContext(source.slice(0, source.indexOf('for (const [id, action]')), context);
  for (const [example, variant, mechanism] of [['weight', 'aging_only', 'aging'], ['safeguard', 'full', 'safeguard']]) {
    const demo = new StarvationDemo(example, variant);
    while (demo.simulation.clock < 5) demo.next();
    const render = () => {
      context.state = { ...demo.simulation, guided: { ...demo.snapshot(), runId: example }, simulationMode: 'manual',
        mode: 'paused', config: { priorityWeights: PRIORITY_WEIGHTS } };
      vm.runInContext('renderMode(state); renderDecision(state); renderIncidentTable(state);', context);
    };
    render();
    assert.equal(get('focusWeight').textContent, '10.50');
    assert.equal(get('focusWait').textContent, '5.00');
    assert.equal(get('focusDiversions').textContent, '2');
    assert.equal(get('focusStay').textContent, demo.latestDecision.stayCost.toFixed(2));
    assert.equal(get('focusSwitch').textContent, demo.latestDecision.switchCost.toFixed(2));
    assert.equal(get('focusReason').dataset.mechanism, mechanism);
    assert.equal(get('focusReason').textContent, demo.snapshot().focus.reason);
    assert.equal(get('focusResponse').textContent, '—');
    assert.equal(get('focusFormula').textContent, '10.50 = 10.00 + 0.10 × 5.00');
    assert.equal(get('focusBefore').textContent, 'STARVE-OLD');
    assert.equal(get('focusAfter').textContent, 'STARVE-OLD');
    assert.match(get('focusCostTime').textContent, /T\+5.00/);
    assert.match(get('focusStage').textContent, new RegExp(`Stage ${example === 'weight' ? 5 : 6}`));
    assert.equal(get('keyComparisonCards').children.length, 3);
    const cards = get('keyComparisonCards').children;
    for (const [index, result] of demo.keyComparison.entries()) {
      assert.match(cards[index].children[1].textContent, new RegExp(result.stayCost.toFixed(2)));
      assert.equal(cards[index].children[2].dataset.mechanism, result.mechanism);
    }
    render();
    assert.equal(get('keyComparisonCards').children[0], cards[0], 'polls retain expanded comparison explanations');
    assert.equal(get('costBreakdown').open, false);
    assert.equal(get('starvationComparison').hidden, true);
    assert.equal(get('incidentForm').hidden, true);
    assert.equal(get('settingsForm').hidden, true);
    assert.equal(get('starvationNextBtn').disabled, false);
    assert.equal(get('starvationPlayBtn').disabled, false);
    demo.play(); demo.advancePlayback(0.5); render();
    assert.equal(get('demoProgress').hidden, false);
    assert.equal(get('starvationPlayBtn').disabled, true);
    assert.equal(get('starvationNextBtn').disabled, false, 'instant stepping can skip playback');
    assert.equal(get('focusFormula').textContent, '10.50 = 10.00 + 0.10 × 5.00');
    const oldRow = get('incidentTableBody').rows.find(r => r.children[0].textContent === 'STARVE-OLD');
    assert.equal(oldRow.className, 'original-incident-row');
    while (!demo.comparison) demo.next();
    render();
    assert.equal(get('starvationComparison').hidden, false);
    assert.equal(get('starvationNextBtn').disabled, true);
    assert.equal(get('starvationComparisonRows').rows.length, 3);
    for (const [index, row] of demo.comparison.entries()) {
      const cells = get('starvationComparisonRows').rows[index].children;
      assert.equal(cells[3].textContent, row.observedResponseMinutes.toFixed(2));
      assert.equal(cells[5].textContent, row.stayCost.toFixed(2));
      assert.equal(cells[6].textContent, row.switchCost.toFixed(2));
      assert.equal(cells[8].textContent, row.reason);
    }
  }
  context.state = { simulationMode: 'manual', mode: 'ready', guided: null };
  vm.runInContext('renderMode(state);', context);
  assert.equal(get('starvationFocus').hidden, true);
  assert.equal(get('starvationComparison').hidden, true);
  assert.equal(get('settingsForm').hidden, false);
  assert.equal(get('incidentForm').hidden, false);
  assert.equal(get('ordinaryPlayback').hidden, false);
  assert.equal(get('starvationExitBtn').disabled, true);
  assert.equal(get('starvationPlayBtn').disabled, true);
  assert.equal(get('starvationKeyComparison').hidden, true);
});

test('dashboard explains aging, shows report-based weights and renders protected costs without claiming a diversion', () => {
  const { createStarvationScenario } = require('../simulation/scenarios');
  const { schedulingWeight } = require('../simulation/aging');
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
  const sim = new Simulation({ ...createStarvationScenario(), aging: { enabled: true } });
  sim.advanceTo(5);
  context.state = {
    ...sim, simulationMode: 'manual', mode: 'paused',
    guided: { kind: 'starvation', phase: 'review', enabled: true },
    incidents: sim.incidents.map(i => ({ ...i, scheduling: schedulingWeight(i, sim.clock, sim.aging) })),
    config: { priorityWeights: PRIORITY_WEIGHTS }
  };
  vm.runInContext('renderMode(state); renderIncidentTable(state); renderDecision(state); applySettings(state);', context);
  assert.equal(get('agingEnabled').checked, true);
  assert.equal(get('agingSettings').hidden, false);
  assert.equal(get('agingFactor').value, 0.1);
  assert.equal(get('agingIncidentHeading').hidden, false);
  const old = get('incidentTableBody').rows.find(row => row.children[0].textContent === 'STARVE-OLD');
  assert.match(old.children[5].textContent, /10 \+ 0.1 × 5.00 = 10.50/);
  assert.match(get('decision').textContent, /safeguard takes precedence/);
  assert.match(get('agingExplanation').textContent, /same weights at the decision time/);
  assert.match(get('starvationStatus').textContent, /two-diversion safeguard/);
  assert.equal(get('costWeightHeading').textContent, 'Effective weight');
  const row = get('costRows').rows.find(r => r.children[0].textContent === 'STARVE-OLD');
  assert.equal(row.children.length, 10);
  assert.equal(row.children[2].textContent, 10.5);
  assert.equal(row.children[7].textContent, 10);
  assert.equal(row.children[8].textContent, '5.00');
  assert.equal(row.children[9].textContent, 0.1);
  const forecast = sim.lastDecision.forecasts.stay.find(r => r.incidentId === 'STARVE-OLD');
  assert.equal(row.children[4].textContent, (forecast.responseTime * 10.5).toFixed(2));
  // Reloading a past decision after arrival must still show all its cost terms.
  context.state.incidents[0].status = 'COMPLETED';
  get('costBreakdown').dataset.signature = '';
  vm.runInContext('renderDecision(state);', context);
  assert.ok(get('costRows').rows.some(r => r.children[0].textContent === 'STARVE-OLD'));
  context.state = { ...context.state, aging: { ...sim.aging, enabled: false }, lastDecision: null };
  vm.runInContext('renderIncidentTable(state); renderDecision(state); applySettings(state);', context);
  assert.equal(get('agingEnabled').checked, false);
  assert.equal(get('agingSettings').hidden, true);
  assert.equal(get('agingExplanation').hidden, true);
  assert.equal(get('agingIncidentHeading').hidden, true);
  assert.equal(get('incidentTableBody').rows[0].children.length, 5);
});

test('scenario controls describe manual presets and automatic benchmark scenarios', () => {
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

  context.state = {
    simulationMode: 'manual', guided: null,
    manualScenario: 'custom',
    incidents: [
      { priority: 'CRITICAL', status: 'PENDING' },
      { priority: 'HIGH', status: 'ASSIGNED' },
      { priority: 'HIGH', status: 'COMPLETED' },
      { priority: 'LOW', status: 'PENDING' }
    ],
    resources: [
      { status: 'AVAILABLE' }, { status: 'EN_ROUTE' },
      { status: 'SERVICING' }, { status: 'UNAVAILABLE', assignedIncidentId: 'incident' }
    ],
    config: {
      manualPresets: {
        custom: {
          description: 'Start with an empty fleet and create incidents and breakdowns yourself.',
          instructions: 'Report calls and use Break down/Restore in the ambulance table.'
        }
      }
    }
  };
  vm.runInContext('renderScenarioInfo(state);', context);
  assert.equal(get('manualScenarioDescription').textContent,
    'Start with an empty fleet and create incidents and breakdowns yourself.');
  assert.equal(get('manualScenarioInstructions').textContent,
    'Report calls and use Break down/Restore in the ambulance table.');
  assert.deepEqual(
    ['reportedIncidentCount', 'criticalIncidentCount', 'highIncidentCount', 'mediumIncidentCount', 'lowIncidentCount']
      .map(id => get(id).textContent),
    ['4', '1', '2', '0', '1']
  );

  context.state = {
    simulationMode: 'automatic', guided: null, scenario: 'high',
    config: {
      scenarios: { high: 'High demand · limited fleet' },
      scenarioDetails: {
        high: {
          description: 'A surge of incidents arrives while only two ambulances are in the fleet.',
          generatedIncidents: 28, fleetSize: 2
        }
      }
    },
    scenarioInfo: {
      description: 'A surge of incidents arrives while only two ambulances are in the fleet.',
      generatedIncidents: 28, fleetSize: 2
    }
  };
  vm.runInContext('renderScenarioInfo(state);', context);
  assert.equal(get('automaticScenarioDescription').textContent,
    'A surge of incidents arrives while only two ambulances are in the fleet.');
  assert.equal(get('automaticScenarioMetrics').textContent, '28 generated incidents · 2 ambulances');

  get('scenario').value = 'normal';
  context.state.config.scenarios.normal = 'Normal demand';
  context.state.config.scenarioDetails = {
    normal: { description: 'Steady incident arrivals across a typical demand period.', generatedIncidents: 10, fleetSize: 3 }
  };
  vm.runInContext('renderScenarioInfo(state);', context);
  assert.equal(get('automaticScenarioDescription').textContent, 'Steady incident arrivals across a typical demand period.');
  assert.equal(get('automaticScenarioMetrics').textContent, '10 generated incidents · 3 ambulances');
});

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
  assert.equal(get('manualScenarioSetting').hidden, false);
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
  assert.equal(get('manualScenarioSetting').hidden, true);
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
    setIcon() { return this; }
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
      marker: point => new Layer(point), divIcon: options => options,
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

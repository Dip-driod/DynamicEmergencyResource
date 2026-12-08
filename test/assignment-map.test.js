const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createAssignmentFixture, finishFixture } = require('./helpers/assignment-fixture');

function mapHarness() {
  class Layer {
    constructor(points, options = {}) { this.points = points; this.options = options; this.members = new Set(); }
    on() { return this; }
    setView() { return this; }
    addTo(parent) { parent.members.add(this); return this; }
    removeLayer(layer) { this.members.delete(layer); }
    bindTooltip(text, options) { this.tooltip = text; this.tooltipOptions = options; return this; }
    setIcon(icon) { this.options.icon = icon; return this; }
    setTooltipContent(text) { this.tooltip = text; return this; }
    setLatLng(point) { this.points = point; return this; }
    setLatLngs(points) { this.points = points; return this; }
    setStyle(style) { this.style = style; return this; }
    fitBounds() { return this; }
    getZoom() { return 12; }
  }
  const groups = [];
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, addEventListener() {}, setAttribute() {} });
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: get, createElement: () => ({}), querySelector: () => ({}), addEventListener() {} },
    window: { L: true },
    L: {
      map: () => new Layer(), tileLayer: () => new Layer(),
      layerGroup: () => { const layer = new Layer(); groups.push(layer); return layer; },
      marker: (point, options) => new Layer(point, options), divIcon: options => options,
      circleMarker: (point, options) => new Layer(point, options), polyline: (points, options) => new Layer(points, options), latLngBounds: points => points
    }
  });
  const script = fs.readFileSync(path.join(__dirname, '..', 'dispatch-map.js'), 'utf8');
  vm.runInContext(script + '\nconst renderMap = createDispatchMap([26.16, 91.746], () => {});', context);
  return { context, get, groups, render(state) {
    context.snapshot = { ...state, simulationMode: 'manual', mode: 'running' };
    vm.runInContext('renderMap(snapshot);', context);
  } };
}

function assertMapMatches(harness, snapshot) {
  const [units, incidents, lines] = harness.groups;
  const point = r => [r.latitude, r.longitude];
  const expected = snapshot.resources.filter(r => r.status === 'EN_ROUTE').map(r =>
    JSON.stringify([point(r), point(snapshot.incidents.find(i => i.id === r.assignedIncidentId))])).sort();
  assert.deepEqual([...lines.members].map(line => JSON.stringify(line.points)).sort(), expected,
    'exactly the current backend routes, with no retained old assignment lines');
  assert.equal(units.members.size, snapshot.resources.length);
  assert.equal(incidents.members.size, snapshot.incidents.length);
  for (const [items, group] of [[snapshot.resources, units], [snapshot.incidents, incidents]]) {
    for (const item of items) {
      const marker = [...group.members].find(m => m.tooltip.textContent.startsWith(`${item.id} ·`));
      assert.ok(marker, `marker for ${item.id}`);
      assert.equal(JSON.stringify(marker.points), JSON.stringify(point(item)));
      if ('assignedIncidentId' in item) {
        const assignment = item.assignedIncidentId ? ` → ${item.assignedIncidentId}` : '';
        assert.equal(marker.tooltip.textContent, `${item.id} · ${item.status.replaceAll('_', ' ')}${assignment}`);
      }
    }
  }
}

test('presentation highlights the original incident and changed destination, then removes guidance on exit', () => {
  const { StarvationDemo } = require('../simulation/starvation-demo');
  const { Simulation } = require('../simulation/simulation');
  const { createManualScenario } = require('../simulation/scenarios');
  const harness = mapHarness();
  const demo = new StarvationDemo('weight', 'original');
  const render = () => harness.render({ ...demo.simulation, guided: { ...demo.snapshot(), runId: 1 } });
  render();
  const halo = [...harness.groups[1].members].find(m => m.tooltip === 'Original incident · STARVE-OLD');
  assert.ok(halo);
  const original = demo.simulation.incidentById('STARVE-OLD');
  assert.equal(JSON.stringify(halo.points), JSON.stringify([original.latitude, original.longitude]));
  demo.next();
  render();
  assert.equal(demo.simulation.clock, 1);
  const line = [...harness.groups[2].members][0];
  const target = demo.simulation.incidentById(demo.simulation.resources[0].assignedIncidentId);
  assert.equal(JSON.stringify(line.points[1]), JSON.stringify([target.latitude, target.longitude]));
  assert.equal(line.style.color, '#dc2626');
  assert.ok(harness.groups[1].members.has(halo));
  const normal = new Simulation(createManualScenario());
  harness.render(normal);
  assert.equal(harness.groups[1].members.has(halo), false);
  assert.equal(harness.groups[1].members.size, 0);
  assert.equal(harness.groups[2].members.size, 0);
  assert.equal(harness.groups[0].members.size, 3);
});

for (const enabled of [false, true]) {
  test(`map follows every event in the six-critical-call sequence and cancels transferred lines, aging ${enabled}`, () => {
    for (const durations of [[8, 8, 8], [12, 5, 12]]) {
      const harness = mapHarness();
      let canceledLine;
      let transferChecks = 0;
      const { sim } = createAssignmentFixture({ enabled, durations, inspect(snapshot, event) {
        harness.render(snapshot);
        assertMapMatches(harness, snapshot);
        const candidate = snapshot.lastDecision?.candidate;
        if (event.type === 'decision' && event.shouldReallocate && candidate.replacementResourceId) {
          const donor = snapshot.resources.find(r => r.id === candidate.redirectedResourceId);
          canceledLine = [...harness.groups[2].members].find(line =>
            line.points[0][0] === donor.latitude && line.points[0][1] === donor.longitude);
          assert.ok(canceledLine);
        }
        if (event.type === 'allocation' && event.reassigned && candidate.replacementResourceId) {
          assert.equal(harness.groups[2].members.has(canceledLine), false, 'old donor line removed on the transfer snapshot');
          transferChecks++;
        }
      } });
      finishFixture(sim, state => { harness.render(state); assertMapMatches(harness, state); });
      assert.equal(harness.groups[2].members.size, 0, 'no stale lines after all services finish');
      if (durations[0] === 12) assert.equal(transferChecks, 1);
    }
  });
}

test('coincident critical incidents have distinct ID-keyed markers and routes despite overlapping positions', () => {
  const harness = mapHarness();
  const { sim } = createAssignmentFixture({ durations: [8, 8, 8],
    locations: [[26.16, 91.76], [26.16, 91.76], [26.16, 91.76]],
    inspect(snapshot) { harness.render(snapshot); assertMapMatches(harness, snapshot); } });
  sim.advanceTo(sim.nextTransition());
  assert.equal(harness.groups[1].members.size, 6);
  const queued = [...harness.groups[1].members].filter(m => m.tooltip.textContent.startsWith('queued-'));
  assert.equal(queued.length, 3);
  assert.equal(new Set(queued.map(m => JSON.stringify(m.points))).size, 1);
  assert.equal(new Set(sim.resources.map(r => r.assignedIncidentId)).size, 3);
  finishFixture(sim);
});

test('an older poll response cannot restore the previous map assignment after a command', async () => {
  const harness = mapHarness();
  const source = fs.readFileSync(path.join(__dirname, '..', 'dashboard.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('for (const [id, action]')), harness.context);
  const { sim } = createAssignmentFixture();
  const older = JSON.parse(JSON.stringify(sim));
  sim.advanceTo(30);
  const newer = JSON.parse(JSON.stringify(sim));
  const rendered = [];
  harness.context.renderSnapshot = snapshot => {
    rendered.push(snapshot.clock);
    harness.render(snapshot);
    assertMapMatches(harness, snapshot);
  };
  let resolveOld;
  const oldResponse = new Promise(resolve => { resolveOld = resolve; });
  harness.context.fetch = url => url === '/api/state' ? oldResponse :
    Promise.resolve({ ok: true, json: async () => newer });
  vm.runInContext('renderDashboard = renderSnapshot;', harness.context);
  const pendingPoll = vm.runInContext('poll();', harness.context);
  await vm.runInContext("send({ action: 'availability' });", harness.context);
  resolveOld({ ok: true, json: async () => older });
  await pendingPoll;
  assert.deepEqual(rendered, [newer.clock]);
  assertMapMatches(harness, newer);
});

test('ambulance icons stay above incident overlays at the exact service coordinates and expose all four states', () => {
  const harness = mapHarness();
  const { sim } = createAssignmentFixture();
  harness.render(sim);
  const unit = [...harness.groups[0].members][0];
  const resource = sim.resources[0];
  const incident = sim.incidentById(resource.assignedIncidentId);
  assert.equal(resource.status, 'SERVICING');
  assert.equal(JSON.stringify(unit.points), JSON.stringify([incident.latitude, incident.longitude]));
  assert.equal(unit.options.zIndexOffset, 1000);
  assert.equal(JSON.stringify(unit.options.icon.iconAnchor), '[18,36]', 'icon sits above its unmodified geographic anchor');
  assert.match(unit.options.icon.html, /<svg/);
  assert.equal(unit.tooltipOptions.permanent, true);
  assert.match(unit.tooltip.textContent, new RegExp(resource.id + '.*SERVICING.*' + incident.id));
  const icons = new Set();
  for (const status of ['AVAILABLE', 'EN_ROUTE', 'SERVICING', 'UNAVAILABLE']) {
    harness.render({ ...sim, resources: [{ ...resource, status }] });
    icons.add(unit.options.icon.className);
    assert.match(unit.tooltip.textContent, new RegExp(status.replaceAll('_', ' ')));
    assert.equal(JSON.stringify(unit.points), JSON.stringify([resource.latitude, resource.longitude]));
  }
  assert.equal(icons.size, 4, 'each ambulance state gets a distinct icon class');
});

test('guided map shows the real preview position, newest call and labelled former destination without duplicating active routes', () => {
  const { StarvationDemo } = require('../simulation/starvation-demo');
  const harness = mapHarness();
  const demo = new StarvationDemo();
  const render = () => harness.render({ ...demo.viewSimulation(), guided: { ...demo.snapshot(), runId: 1 } });
  render();
  demo.play(); demo.advancePlayback(2);
  render();
  const unit = [...harness.groups[0].members][0];
  assert.equal(unit.points[1], demo.viewSimulation().resources[0].longitude);
  assert.notEqual(unit.points[1], demo.simulation.resources[0].longitude);
  demo.next(); render();
  const guide = harness.groups[3];
  const newCall = [...guide.members].find(m => m.tooltip?.textContent.startsWith('New call'));
  assert.ok(newCall);
  assert.match(newCall.tooltip.textContent, new RegExp(demo.reassessment.afterId));
  const formerRoute = [...guide.members].find(m => m.options.dashArray === '3 9');
  assert.equal(JSON.stringify(formerRoute.points[1]), JSON.stringify([26.183, 91.824]));
  assert.equal(harness.groups[2].members.size, 1, 'only one actual assignment route');
  assert.match(harness.get('mapStatus').textContent, /changed direction/);
  demo.next(); render();
  assert.equal(demo.simulation.resources[0].status, 'SERVICING');
  assert.equal(guide.members.has(formerRoute), false, 'former route disappears on arrival');
  assert.equal(harness.groups[2].members.size, 0);
  harness.render({ resources: [], incidents: [] });
  assert.equal(guide.members.size, 0, 'guidance clears on exit');
});

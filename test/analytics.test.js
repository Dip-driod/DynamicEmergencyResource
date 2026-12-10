const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const { createServer } = require('../server');

async function startServer(t, options = {}) {
  const server = createServer(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('analytics static assets, dashboard link, API data, and CSV downloads match disk outputs', async t => {
  const base = await startServer(t);

  const dashHtml = await fetch(base + '/').then(r => r.text());
  assert.match(dashHtml, /href="\/analytics\.html"/);

  for (const [route, typePrefix] of [
    ['/analytics.html', 'text/html'],
    ['/analytics.js', 'text/javascript'],
    ['/analytics.css', 'text/css']
  ]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith(typePrefix));
  }

  const data = await fetch(base + '/api/analytics').then(r => r.json());
  assert.equal(data.datasets.baseline.available, true);
  assert.equal(data.datasets.ablation.available, true);
  assert.equal(data.datasets.sensitivity.available, true);
  assert.equal(data.datasets.validation.available, true);
  assert.equal(data.datasets.baseline.rows.length, 16);
  assert.equal(data.datasets.ablation.rows.length, 12);
  assert.equal(data.datasets.sensitivity.rows.length, 108);
  assert.equal(data.datasets.validation.rows.length, 8);
  assert.equal(data.manifest.counts.sensitivityExecutedRuns, 2640);

  // Verify missing reached-only cell (agingFactor=0 in high demand has 0/192 low reached) is null, never 0.
  const zeroAgingHigh = data.datasets.sensitivity.rows.find(
    r => r.parameter === 'agingFactor' && r.settingValue === 0 && r.scenario === 'high'
  );
  assert.equal(zeroAgingHigh.totalLowResponded, 0);
  assert.equal(zeroAgingHigh.lowResponseMinutes, null);

  // Verify downloads match exact disk contents and reject invalid filenames
  for (const filename of ['sensitivity-summary.csv', 'ablation-summary.csv', 'experiment-manifest.json']) {
    const res = await fetch(`${base}/api/analytics/download/${filename}`);
    assert.equal(res.status, 200);
    const body = await res.text();
    const expected = fs.readFileSync(path.join(__dirname, '..', 'results', filename), 'utf8');
    assert.equal(body, expected);
  }
  assert.equal((await fetch(`${base}/api/analytics/download/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/api/analytics/download/..%2Fpackage.json`)).status, 404);
});

test('analytics API handles missing results directory with command hints and never triggers simulations automatically', async t => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erc-empty-results-'));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  const base = await startServer(t, { resultsDir: emptyDir });

  const data = await fetch(base + '/api/analytics').then(r => r.json());
  assert.equal(data.datasets.baseline.available, false);
  assert.equal(data.datasets.ablation.available, false);
  assert.equal(data.datasets.sensitivity.available, false);
  assert.equal(data.datasets.sensitivity.command, 'npm run experiment:sensitivity');
  assert.equal(data.manifest, null);
  assert.equal(fs.readdirSync(emptyDir).length, 0, 'loading analytics must not auto-generate files');
  assert.equal((await fetch(`${base}/api/analytics/download/sensitivity-summary.csv`)).status, 404);
});

class MockNode {
  constructor(tag = 'div') {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.style = {};
    this.textContent = '';
    this.classList = { add() {}, remove() {} };
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'data-tab') this.dataset = { ...(this.dataset || {}), tab: String(v) };
  }
  addEventListener() {}
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  get rows() { return this.children; }
  insertRow() { const r = new MockNode('tr'); this.append(r); return r; }
  insertCell() { return this.insertRow(); }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
}

test('analytics.js renders all four tabs, categorical/numeric sweeps, and omits missing response values', async t => {
  const base = await startServer(t);
  const analyticsData = await fetch(base + '/api/analytics').then(r => r.json());

  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new MockNode(id));
    return elements.get(id);
  };
  const tabs = ['baseline', 'ablation', 'sensitivity', 'validation'].map(name => {
    const n = new MockNode('button');
    n.dataset = { tab: name };
    return n;
  });
  const context = vm.createContext({
    fetch: async () => ({ ok: true, json: async () => analyticsData }),
    document: {
      getElementById: get,
      querySelectorAll: () => tabs,
      createElement: tag => new MockNode(tag),
      createElementNS: (_ns, tag) => new MockNode(tag),
      createTextNode: txt => ({ textContent: String(txt) })
    }
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'analytics.js'), 'utf8');
  vm.runInContext(source, context);
  await vm.runInContext('init()', context);

  for (const tab of ['baseline', 'ablation', 'sensitivity', 'validation']) {
    vm.runInContext(`switchTab('${tab}');`, context);
    assert.equal(get('emptyStateContainer').hidden, true);
    assert.equal(get('analyticsContent').hidden, false);
    assert.ok(get('analyticsTableBody').rows.length > 0);
    assert.ok(get('mainChartHost').children.length > 0);
  }

  // Test sensitivity with agingFactor + lowResponseMinutes (missing 0-reached point at alpha=0)
  vm.runInContext(`
    switchTab('sensitivity');
    el('parameterSelect').value = 'agingFactor';
    el('scenarioSelect').value = 'high';
    el('metricSelect').value = 'lowResponseMinutes';
    renderActiveTab();
  `, context);
  const firstRowText = get('analyticsTableBody').rows[0].children[2].textContent;
  assert.equal(firstRowText, '— (0 reached)');

  // Test categorical priorityWeights sweep
  vm.runInContext(`
    el('parameterSelect').value = 'priorityWeights';
    el('metricSelect').value = 'weightedDelay';
    renderActiveTab();
  `, context);
  assert.equal(get('analyticsTableBody').rows.length, 4);
});

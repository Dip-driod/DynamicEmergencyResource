const SVG_NS = 'http://www.w3.org/2000/svg';

const STRATEGY_COLORS = {
  fcfs: '#64748b',
  nearest: '#0e7490',
  priority: '#d97706',
  dynamic: '#184abb'
};

const ABLATION_COLORS = {
  original: '#64748b',
  aging_only: '#d97706',
  aging_safeguards: '#184abb'
};

const VALIDATION_COLORS = ['#184abb', '#0e7490', '#d97706', '#6d28d9'];

const METRIC_META = {
  weightedDelay: { label: 'Fixed-weight delay', unit: 'weighted min', lowerBetter: true, decimals: 2, hasDist: true },
  averageResponseMinutes: { label: 'Mean reached response', unit: 'min', lowerBetter: true, decimals: 2, hasDist: true },
  criticalResponseMinutes: { label: 'Critical reached response', unit: 'min', lowerBetter: true, decimals: 2, hasDist: true },
  lowResponseMinutes: { label: 'Low-priority reached response', unit: 'min', lowerBetter: true, decimals: 2, hasDist: true },
  maxWaitingMinutes: { label: 'Mean per-run max wait (censored)', unit: 'min', lowerBetter: true, decimals: 2, hasDist: true },
  maxReachedResponseMinutes: { label: 'Mean per-run max reached response', unit: 'min', lowerBetter: true, decimals: 2, hasDist: true },
  reallocations: { label: 'Voluntary reallocations / run', unit: 'count', lowerBetter: null, decimals: 2, hasDist: true },
  utilisationPercent: { label: 'Fleet utilisation', unit: '%', lowerBetter: null, decimals: 2, hasDist: true },
  overallCoverage: { label: 'Overall reach coverage', unit: '%', lowerBetter: false, decimals: 1, isPctRatio: true },
  criticalCoverage: { label: 'Critical reach coverage', unit: '%', lowerBetter: false, decimals: 1, isPctRatio: true },
  lowCoverage: { label: 'Low-priority reach coverage', unit: '%', lowerBetter: false, decimals: 1, isPctRatio: true },
  unassigned: { label: 'Unassigned at cutoff', unit: 'incidents', lowerBetter: true, decimals: 2 }
};

const TAB_METRICS = {
  baseline: ['weightedDelay', 'averageResponseMinutes', 'criticalResponseMinutes', 'unassigned', 'reallocations', 'utilisationPercent', 'overallCoverage', 'criticalCoverage'],
  ablation: ['weightedDelay', 'averageResponseMinutes', 'criticalResponseMinutes', 'lowResponseMinutes', 'maxWaitingMinutes', 'maxReachedResponseMinutes', 'reallocations', 'utilisationPercent', 'overallCoverage', 'criticalCoverage', 'lowCoverage'],
  sensitivity: ['weightedDelay', 'averageResponseMinutes', 'criticalResponseMinutes', 'lowResponseMinutes', 'maxWaitingMinutes', 'reallocations', 'utilisationPercent', 'overallCoverage', 'criticalCoverage', 'lowCoverage'],
  validation: ['weightedDelay', 'averageResponseMinutes', 'criticalResponseMinutes', 'lowResponseMinutes', 'maxWaitingMinutes', 'reallocations', 'overallCoverage', 'criticalCoverage', 'lowCoverage']
};

const DOWNLOAD_MAP = {
  baseline: ['experiment-summary.csv', 'experiment-runs.csv'],
  ablation: ['ablation-summary.csv', 'ablation-runs.csv'],
  sensitivity: ['sensitivity-summary.csv', 'sensitivity-runs.csv'],
  validation: ['validation-summary.csv', 'validation-runs.csv']
};

let payload = null;
let activeTab = 'baseline';

const el = id => document.getElementById(id);

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function fmt(val, decimals = 2) {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Number(val).toFixed(decimals);
}

function metricDisplayValue(row, metricKey) {
  const raw = row[metricKey];
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  return METRIC_META[metricKey]?.isPctRatio ? raw * 100 : raw;
}

function formatMetric(row, metricKey) {
  const val = metricDisplayValue(row, metricKey);
  if (val === null) return '— (0 reached)';
  const meta = METRIC_META[metricKey];
  return meta.isPctRatio ? `${val.toFixed(1)}%` : val.toFixed(meta.decimals);
}

function formatCoverage(responded, total) {
  if (!total) return '—';
  return `${responded} / ${total} (${((responded / total) * 100).toFixed(1)}%)`;
}

function niceScale(minVal, maxVal, includeZero = false) {
  let min = includeZero ? Math.min(0, minVal) : minVal;
  let max = maxVal;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 0.5, 1] };
  if (min === max) {
    min = includeZero ? 0 : min - 1;
    max = max + 1;
  }
  const span = max - min;
  const rawStep = span / 5;
  const pow10 = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / pow10;
  const stepFactor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = stepFactor * pow10;
  const lo = includeZero && min >= 0 ? 0 : Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { min: lo, max: ticks[ticks.length - 1], ticks };
}

function addTooltipSupport(host) {
  const tip = document.createElement('div');
  tip.className = 'chart-tooltip';
  tip.hidden = true;
  host.append(tip);
  return {
    show(x, y, lines) {
      tip.replaceChildren();
      lines.forEach((line, i) => {
        if (i > 0) tip.append(document.createElement('br'));
        tip.append(document.createTextNode(line));
      });
      tip.hidden = false;
      const maxLeft = Math.max(8, host.clientWidth - 210);
      tip.style.left = `${Math.min(Math.max(8, x + 12), maxLeft)}px`;
      tip.style.top = `${Math.max(6, y - 34)}px`;
    },
    hide() {
      tip.hidden = true;
    }
  };
}

function renderBarChart(host, {
  items,
  unit = '',
  width = 680,
  height = 330,
  showErrorBars = false,
  yMinZero = true,
  horizontalRef = null
}) {
  host.replaceChildren();
  const validValues = items.flatMap(d => {
    const vals = [];
    if (d.value !== null && Number.isFinite(d.value)) {
      vals.push(d.value);
      if (showErrorBars && d.low !== null && d.high !== null) {
        vals.push(d.low, d.high);
      }
    }
    return vals;
  });
  if (horizontalRef !== null && Number.isFinite(horizontalRef)) validValues.push(horizontalRef);

  if (!validValues.length) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'No reached observations in this category (missing values are omitted, never plotted as 0).';
    host.append(note);
    return;
  }

  const pad = { top: 24, right: 20, bottom: 56, left: 66 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const scale = niceScale(Math.min(...validValues), Math.max(...validValues), yMinZero);
  const yOf = v => pad.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': `Bar chart (${unit || 'metric'})`
  });

  for (const tick of scale.ticks) {
    const y = yOf(tick);
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: y, y2: y, stroke: '#e2e8f0', 'stroke-width': 1 }));
    svg.append(svgEl('text', {
      x: pad.left - 8, y: y + 4, 'text-anchor': 'end', fill: '#52667d', 'font-size': 11
    }, Math.abs(tick) >= 1000 ? tick.toLocaleString() : String(Number(tick.toFixed(2)))));
  }
  if (unit) {
    svg.append(svgEl('text', {
      x: 16, y: pad.top + plotH / 2,
      transform: `rotate(-90 16 ${pad.top + plotH / 2})`,
      'text-anchor': 'middle', fill: '#52667d', 'font-size': 11, 'font-weight': 650
    }, unit));
  }

  if (horizontalRef !== null && Number.isFinite(horizontalRef)) {
    const ry = yOf(horizontalRef);
    svg.append(svgEl('line', {
      x1: pad.left, x2: width - pad.right, y1: ry, y2: ry,
      stroke: '#0f172a', 'stroke-width': 1.5, 'stroke-dasharray': '5 4'
    }));
  }

  const tooltip = addTooltipSupport(host);
  const slotW = plotW / Math.max(1, items.length);
  const barW = Math.min(62, slotW * 0.56);
  const zeroY = yOf(Math.max(scale.min, 0));

  items.forEach((item, idx) => {
    const cx = pad.left + slotW * (idx + 0.5);
    const xLabel = svgEl('text', {
      x: cx, y: height - pad.bottom + 18, 'text-anchor': 'middle',
      fill: item.isDefault ? '#184abb' : '#334155',
      'font-size': 11.5, 'font-weight': item.isDefault ? 700 : 600
    }, item.shortLabel ?? item.label);
    svg.append(xLabel);
    if (item.subLabel) {
      svg.append(svgEl('text', {
        x: cx, y: height - pad.bottom + 33, 'text-anchor': 'middle', fill: '#64748b', 'font-size': 10
      }, item.subLabel));
    }

    if (item.value === null || !Number.isFinite(item.value)) {
      svg.append(svgEl('text', {
        x: cx, y: zeroY - 8, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 10.5
      }, 'N/A'));
      return;
    }

    const barTop = yOf(item.value);
    const barH = Math.max(1, zeroY - barTop);
    const rect = svgEl('rect', {
      x: cx - barW / 2, y: barTop, width: barW, height: barH, rx: 4,
      fill: item.color ?? '#184abb',
      stroke: item.isDefault ? '#0e2342' : 'none',
      'stroke-width': item.isDefault ? 2 : 0
    });

    if (showErrorBars && item.low !== null && item.high !== null && Number.isFinite(item.low) && Number.isFinite(item.high)) {
      const yLo = yOf(Math.max(scale.min, item.low));
      const yHi = yOf(item.high);
      svg.append(svgEl('line', { x1: cx, x2: cx, y1: yHi, y2: yLo, stroke: '#1e293b', 'stroke-width': 1.5 }));
      svg.append(svgEl('line', { x1: cx - 6, x2: cx + 6, y1: yHi, y2: yHi, stroke: '#1e293b', 'stroke-width': 1.5 }));
      svg.append(svgEl('line', { x1: cx - 6, x2: cx + 6, y1: yLo, y2: yLo, stroke: '#1e293b', 'stroke-width': 1.5 }));
    }

    const labelY = showErrorBars && item.high !== null ? Math.min(barTop, yOf(item.high)) - 6 : barTop - 6;
    svg.append(rect);
    svg.append(svgEl('text', {
      x: cx, y: Math.max(13, labelY), 'text-anchor': 'middle', fill: '#172b42', 'font-size': 11, 'font-weight': 650
    }, item.valueText ?? fmt(item.value)));

    rect.addEventListener('mousemove', evt => {
      const bounds = host.getBoundingClientRect();
      tooltip.show(evt.clientX - bounds.left, evt.clientY - bounds.top, item.tooltipLines ?? [item.label, item.valueText ?? fmt(item.value)]);
    });
    rect.addEventListener('mouseleave', () => tooltip.hide());
  });

  svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: zeroY, y2: zeroY, stroke: '#94a3b8', 'stroke-width': 1.2 }));
  host.append(svg);
}

function renderSensitivityLineChart(host, {
  points,
  xLabel,
  unit,
  width = 680,
  height = 330,
  showBand = true,
  compact = false
}) {
  host.replaceChildren();
  const observed = points.filter(p => p.value !== null && Number.isFinite(p.value));
  if (!observed.length) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'No reached observations in this category (0 reached across runs).';
    host.append(note);
    return;
  }

  const allVals = observed.flatMap(p => {
    const arr = [p.value];
    if (showBand && p.bandLow !== null && p.bandHigh !== null) arr.push(p.bandLow, p.bandHigh);
    return arr;
  });
  const pad = compact
    ? { top: 16, right: 14, bottom: 32, left: 48 }
    : { top: 24, right: 24, bottom: 48, left: 66 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const yScale = niceScale(Math.min(...allVals), Math.max(...allVals), false);
  const xVals = points.map(p => p.x);
  const xMin = Math.min(...xVals);
  const xMax = Math.max(...xVals);
  const xOf = x => xMax === xMin ? pad.left + plotW / 2 : pad.left + ((x - xMin) / (xMax - xMin)) * plotW;
  const yOf = y => pad.top + plotH - ((y - yScale.min) / (yScale.max - yScale.min)) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': `Sensitivity sweep for ${xLabel}`
  });

  for (const tick of yScale.ticks) {
    const y = yOf(tick);
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: y, y2: y, stroke: '#e2e8f0', 'stroke-width': 1 }));
    svg.append(svgEl('text', {
      x: pad.left - 6, y: y + 4, 'text-anchor': 'end', fill: '#52667d', 'font-size': compact ? 9.5 : 11
    }, Math.abs(tick) >= 1000 ? tick.toLocaleString() : String(Number(tick.toFixed(2)))));
  }

  if (!compact && unit) {
    svg.append(svgEl('text', {
      x: 16, y: pad.top + plotH / 2,
      transform: `rotate(-90 16 ${pad.top + plotH / 2})`,
      'text-anchor': 'middle', fill: '#52667d', 'font-size': 11, 'font-weight': 650
    }, unit));
  }
  if (!compact && xLabel) {
    svg.append(svgEl('text', {
      x: pad.left + plotW / 2, y: height - 6,
      'text-anchor': 'middle', fill: '#52667d', 'font-size': 11, 'font-weight': 650
    }, xLabel));
  }

  const defPoint = points.find(p => p.isDefault);
  if (defPoint && defPoint.value !== null) {
    const dx = xOf(defPoint.x);
    const dy = yOf(defPoint.value);
    svg.append(svgEl('line', {
      x1: pad.left, x2: width - pad.right, y1: dy, y2: dy,
      stroke: '#64748b', 'stroke-width': 1.2, 'stroke-dasharray': '4 4'
    }));
    svg.append(svgEl('line', {
      x1: dx, x2: dx, y1: pad.top, y2: pad.top + plotH,
      stroke: '#184abb', 'stroke-width': 1.2, 'stroke-dasharray': '4 4', opacity: 0.7
    }));
  }

  if (showBand && observed.length > 1 && observed.every(p => p.bandLow !== null && p.bandHigh !== null)) {
    const upper = observed.map(p => `${xOf(p.x)},${yOf(p.bandHigh)}`);
    const lower = observed.slice().reverse().map(p => `${xOf(p.x)},${yOf(p.bandLow)}`);
    svg.append(svgEl('polygon', {
      points: [...upper, ...lower].join(' '),
      fill: '#184abb',
      opacity: 0.12
    }));
  }

  // Draw polyline segments across contiguous non-null points (never interpolating across missing)
  let segment = [];
  const flushSegment = () => {
    if (segment.length >= 2) {
      svg.append(svgEl('polyline', {
        fill: 'none', stroke: '#184abb', 'stroke-width': compact ? 2 : 2.5,
        points: segment.map(p => `${xOf(p.x)},${yOf(p.value)}`).join(' ')
      }));
    }
    segment = [];
  };
  for (const p of points) {
    if (p.value !== null && Number.isFinite(p.value)) segment.push(p);
    else flushSegment();
  }
  flushSegment();

  const tooltip = compact ? null : addTooltipSupport(host);
  points.forEach(p => {
    const cx = xOf(p.x);
    svg.append(svgEl('text', {
      x: cx, y: height - pad.bottom + (compact ? 14 : 18), 'text-anchor': 'middle',
      fill: p.isDefault ? '#184abb' : '#475569',
      'font-size': compact ? 9.5 : 11, 'font-weight': p.isDefault ? 700 : 500
    }, String(p.x)));

    if (p.value === null || !Number.isFinite(p.value)) {
      svg.append(svgEl('text', {
        x: cx, y: pad.top + plotH - 8, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 10
      }, 'N/A'));
      return;
    }

    const cy = yOf(p.value);
    if (p.isDefault) {
      svg.append(svgEl('circle', { cx, cy, r: compact ? 6 : 8, fill: 'none', stroke: '#184abb', 'stroke-width': 2 }));
    }
    const dot = svgEl('circle', {
      cx, cy, r: compact ? 3.5 : 5,
      fill: p.isDefault ? '#184abb' : '#0e7490',
      stroke: '#fff', 'stroke-width': 1.5
    });
    svg.append(dot);

    if (!compact) {
      svg.append(svgEl('text', {
        x: cx, y: Math.max(13, cy - 10), 'text-anchor': 'middle',
        fill: '#172b42', 'font-size': 10.5, 'font-weight': 650
      }, p.valueText ?? fmt(p.value)));

      dot.addEventListener('mousemove', evt => {
        const bounds = host.getBoundingClientRect();
        tooltip.show(evt.clientX - bounds.left, evt.clientY - bounds.top, p.tooltipLines);
      });
      dot.addEventListener('mouseleave', () => tooltip.hide());
    }
  });

  svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: pad.top + plotH, y2: pad.top + plotH, stroke: '#94a3b8', 'stroke-width': 1.2 }));
  host.append(svg);
}

function renderGroupedBarChart(host, {
  groups,
  series,
  unit = '',
  width = 680,
  height = 330
}) {
  host.replaceChildren();
  const values = groups.flatMap(g => g.values.filter(v => v !== null && Number.isFinite(v)));
  if (!values.length) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'No observations available.';
    host.append(note);
    return;
  }

  const pad = { top: 24, right: 16, bottom: 48, left: 60 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const scale = niceScale(Math.min(...values), Math.max(...values), true);
  const yOf = v => pad.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: 'chart-svg', role: 'img', 'aria-label': `Grouped comparison (${unit})` });
  for (const tick of scale.ticks) {
    const y = yOf(tick);
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: y, y2: y, stroke: '#e2e8f0', 'stroke-width': 1 }));
    svg.append(svgEl('text', { x: pad.left - 7, y: y + 4, 'text-anchor': 'end', fill: '#52667d', 'font-size': 11 }, String(Number(tick.toFixed(2)))));
  }
  if (unit) {
    svg.append(svgEl('text', {
      x: 15, y: pad.top + plotH / 2,
      transform: `rotate(-90 15 ${pad.top + plotH / 2})`,
      'text-anchor': 'middle', fill: '#52667d', 'font-size': 11, 'font-weight': 650
    }, unit));
  }

  const tooltip = addTooltipSupport(host);
  const groupW = plotW / Math.max(1, groups.length);
  const innerW = groupW * 0.76;
  const barW = Math.min(28, innerW / Math.max(1, series.length));
  const zeroY = yOf(Math.max(scale.min, 0));

  groups.forEach((group, gi) => {
    const gx = pad.left + groupW * (gi + 0.5);
    svg.append(svgEl('text', {
      x: gx, y: height - pad.bottom + 18, 'text-anchor': 'middle', fill: '#334155', 'font-size': 11.5, 'font-weight': 650
    }, group.label));

    const totalBarsW = barW * series.length + 4 * (series.length - 1);
    const startX = gx - totalBarsW / 2;
    group.values.forEach((v, si) => {
      const bx = startX + si * (barW + 4);
      if (v === null || !Number.isFinite(v)) {
        svg.append(svgEl('text', { x: bx + barW / 2, y: zeroY - 6, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 9.5 }, '—'));
        return;
      }
      const by = yOf(v);
      const rect = svgEl('rect', {
        x: bx, y: by, width: barW, height: Math.max(1, zeroY - by), rx: 3, fill: series[si].color
      });
      svg.append(rect);
      rect.addEventListener('mousemove', evt => {
        const bounds = host.getBoundingClientRect();
        const extra = group.notes?.[si] ? ` (${group.notes[si]})` : '';
        tooltip.show(evt.clientX - bounds.left, evt.clientY - bounds.top, [
          `${group.label} · ${series[si].label}`,
          `${fmt(v, 1)}${unit === '%' ? '%' : ` ${unit}`}${extra}`
        ]);
      });
      rect.addEventListener('mouseleave', () => tooltip.hide());
    });
  });

  svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: zeroY, y2: zeroY, stroke: '#94a3b8', 'stroke-width': 1.2 }));
  host.append(svg);
}

function setLegend(host, items) {
  host.replaceChildren(...items.map(item => {
    const wrap = document.createElement('span');
    wrap.className = 'legend-item';
    const marker = document.createElement('span');
    marker.className = item.dashed ? 'legend-line' : 'legend-swatch';
    if (!item.dashed) marker.style.background = item.color;
    wrap.append(marker, document.createTextNode(item.label));
    return wrap;
  }));
}

function populateSelect(select, entries, preferred) {
  const prev = select.value;
  select.replaceChildren(...entries.map(([value, label]) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    return opt;
  }));
  if (entries.some(([v]) => v === prev)) select.value = prev;
  else if (preferred && entries.some(([v]) => v === preferred)) select.value = preferred;
}

function renderEmptyState(datasetKey) {
  const ds = payload.datasets[datasetKey];
  el('analyticsContent').hidden = true;
  el('emptyStateContainer').hidden = false;
  el('emptyStateContainer').replaceChildren();
  const box = document.createElement('div');
  box.className = 'panel empty-state';
  const h = document.createElement('h2');
  h.textContent = `Precomputed results for "${ds.file}" were not found`;
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = 'Analytics loads precomputed CSV outputs without blocking the live simulation. Generate the results using:';
  const code = document.createElement('code');
  code.textContent = ds.command;
  box.append(h, p, code);
  el('emptyStateContainer').append(box);
}

function updateDownloadLinks() {
  const [summaryFile, runsFile] = DOWNLOAD_MAP[activeTab];
  const manifestAvailable = Boolean(payload.filesAvailable['experiment-manifest.json']);
  const setLink = (node, filename) => {
    node.href = `/api/analytics/download/${filename}`;
    const ok = Boolean(payload.filesAvailable[filename]);
    node.setAttribute('aria-disabled', ok ? 'false' : 'true');
  };
  setLink(el('downloadSummary'), summaryFile);
  setLink(el('downloadRuns'), runsFile);
  setLink(el('downloadManifest'), 'experiment-manifest.json');
  el('downloadManifest').hidden = !manifestAvailable;
}

function renderTable(headers, rows, defaultPredicate = () => false) {
  const head = el('analyticsTableHead');
  head.replaceChildren();
  const hr = head.insertRow();
  headers.forEach(title => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    hr.append(th);
  });

  const body = el('analyticsTableBody');
  body.replaceChildren();
  rows.forEach(cells => {
    const tr = body.insertRow();
    if (defaultPredicate(cells)) tr.className = 'is-default';
    cells.forEach(cellVal => {
      const td = tr.insertCell();
      if (cellVal && typeof cellVal === 'object' && cellVal.node) td.append(cellVal.node);
      else td.textContent = String(cellVal ?? '—');
    });
  });
}

function deltaNode(delta, lowerBetter, unit = '', decimals = 2) {
  const span = document.createElement('span');
  if (delta === null || !Number.isFinite(delta)) {
    span.className = 'delta-neutral';
    span.textContent = '—';
    return { node: span };
  }
  const sign = delta > 0 ? '+' : '';
  span.textContent = `${sign}${delta.toFixed(decimals)}${unit}`;
  if (Math.abs(delta) < 1e-9 || lowerBetter === null) span.className = 'delta-neutral';
  else if ((lowerBetter && delta < 0) || (!lowerBetter && delta > 0)) span.className = 'delta-pos';
  else span.className = 'delta-neg';
  return { node: span };
}

function setCallout(text, kind = '') {
  const host = el('calloutContainer');
  host.replaceChildren();
  if (!text) return;
  const div = document.createElement('div');
  div.className = `callout ${kind}`.trim();
  div.textContent = text;
  host.append(div);
}

function renderBaselineView() {
  const ds = payload.datasets.baseline;
  if (!ds.available) return renderEmptyState('baseline');
  el('analyticsContent').hidden = false;
  el('emptyStateContainer').hidden = true;

  const scenKey = el('scenarioSelect').value;
  const metricKey = el('metricSelect').value;
  const meta = METRIC_META[metricKey];
  const rows = scenKey === 'all' ? ds.rows : ds.rows.filter(r => r.scenario === scenKey);
  const first = rows[0];

  el('kpiRuns').textContent = String(rows.reduce((s, r) => s + r.runs, 0));
  el('kpiRunsSub').textContent = scenKey === 'all' ? '4 strategies × 4 scenarios × 30 seeds' : '4 strategies × 30 seeds';
  el('kpiSeeds').textContent = `${first.firstSeed}–${first.firstSeed + first.runs - 1}`;
  el('kpiSeedsSub').textContent = `${first.runs} seeds per strategy`;
  el('kpiScenario').textContent = scenKey === 'all' ? 'All 4 scenarios' : payload.scenarios[scenKey];
  el('kpiScenarioSub').textContent = scenKey === 'all' ? '3 units (2 in high demand) · 90 min' : `${first.fleetSize} ambulances · ${first.horizonMinutes} min`;
  el('kpiReference').textContent = 'DCR + 3 baselines';
  el('kpiReferenceSub').textContent = `Speed ${first.averageSpeedKmh} km/h · penalty ${first.switchingPenalty}`;

  setCallout(
    scenKey === 'high' || scenKey === 'all'
      ? 'Note: Under High Demand (28 calls, 2 ambulances), Dynamic reallocation reduces fixed-weight delay vs Priority Nearest (4,894.00 vs 5,276.90), while mean reached-call response rises slightly (28.43 vs 28.06 min) and Nearest Resource First achieves lower unweighted mean response (27.28 min).'
      : 'Paired synthetic benchmark across 4 dispatch strategies using identical seeded incident streams and breakdowns.',
    'info'
  );

  el('chartsGrid').classList.remove('single-col');
  el('secondaryChartPanel').hidden = false;

  if (scenKey === 'all') {
    el('mainChartTitle').textContent = `${meta.label} across all scenarios`;
    el('mainChartSubtitle').textContent = `Grouped comparison across all 4 benchmark scenarios (${meta.unit}).`;
    const series = Object.entries(payload.strategies).map(([k, label]) => ({ key: k, label, color: STRATEGY_COLORS[k] }));
    const groups = Object.entries(payload.scenarios).map(([sKey, sLabel]) => ({
      label: sLabel.split(' · ')[0],
      values: series.map(s => {
        const match = ds.rows.find(r => r.scenario === sKey && r.strategy === s.key);
        if (!match) return null;
        if (metricKey === 'overallCoverage') return (match.totalResponded / match.totalIncidents) * 100;
        if (metricKey === 'criticalCoverage') return (match.totalCriticalResponded / match.totalCritical) * 100;
        return metricDisplayValue(match, metricKey);
      })
    }));
    renderGroupedBarChart(el('mainChartHost'), { groups, series, unit: meta.unit });
    setLegend(el('mainChartLegend'), series);
  } else {
    el('mainChartTitle').textContent = `${meta.label} · ${payload.scenarios[scenKey]}`;
    el('mainChartSubtitle').textContent = `Mean across ${first.runs} seeds (${meta.unit}).`;
    const items = rows.map(r => {
      let val = metricDisplayValue(r, metricKey);
      if (metricKey === 'overallCoverage') val = (r.totalResponded / r.totalIncidents) * 100;
      if (metricKey === 'criticalCoverage') val = (r.totalCriticalResponded / r.totalCritical) * 100;
      return {
        label: payload.strategies[r.strategy],
        shortLabel: r.strategy.toUpperCase(),
        value: val,
        valueText: val === null ? 'N/A' : meta.isPctRatio ? `${val.toFixed(1)}%` : fmt(val, meta.decimals),
        color: STRATEGY_COLORS[r.strategy],
        tooltipLines: [
          payload.strategies[r.strategy],
          `${meta.label}: ${val === null ? 'N/A' : fmt(val, meta.decimals)} ${meta.unit}`,
          `Reached: ${r.totalResponded}/${r.totalIncidents} · Critical: ${r.totalCriticalResponded}/${r.totalCritical}`
        ]
      };
    });
    renderBarChart(el('mainChartHost'), { items, unit: meta.unit });
    setLegend(el('mainChartLegend'), Object.entries(payload.strategies).map(([k, label]) => ({ label, color: STRATEGY_COLORS[k] })));
  }

  el('secondaryChartTitle').textContent = 'Overall vs Critical Reach Coverage (%)';
  el('secondaryChartSubtitle').textContent = scenKey === 'all' ? 'Coverage across all scenarios (hover for reached/total).' : `Coverage in ${payload.scenarios[scenKey]} (hover for reached/total).`;
  const covRows = scenKey === 'all'
    ? Object.keys(payload.strategies).map(k => {
        const subset = ds.rows.filter(r => r.strategy === k);
        const tot = subset.reduce((s, r) => s + r.totalIncidents, 0);
        const res = subset.reduce((s, r) => s + r.totalResponded, 0);
        const cTot = subset.reduce((s, r) => s + r.totalCritical, 0);
        const cRes = subset.reduce((s, r) => s + r.totalCriticalResponded, 0);
        return { strategy: k, tot, res, cTot, cRes };
      })
    : rows.map(r => ({
        strategy: r.strategy, tot: r.totalIncidents, res: r.totalResponded,
        cTot: r.totalCritical, cRes: r.totalCriticalResponded
      }));
  renderGroupedBarChart(el('secondaryChartHost'), {
    groups: covRows.map(r => ({
      label: r.strategy.toUpperCase(),
      values: [(r.res / r.tot) * 100, (r.cRes / r.cTot) * 100],
      notes: [`${r.res}/${r.tot}`, `${r.cRes}/${r.cTot}`]
    })),
    series: [
      { label: 'Overall coverage', color: '#0e7490' },
      { label: 'Critical coverage', color: '#184abb' }
    ],
    unit: '%'
  });
  setLegend(el('secondaryChartLegend'), [
    { label: 'Overall coverage (%)', color: '#0e7490' },
    { label: 'Critical coverage (%)', color: '#184abb' }
  ]);

  el('tableHeading').textContent = 'Baseline benchmark summary';
  el('tableSubtitle').textContent = 'Values from results/experiment-summary.csv.';
  renderTable(
    ['Scenario', 'Strategy', 'Fixed-weight delay', 'Mean response (min)', 'Critical response (min)', 'Unassigned', 'Not reached', 'Reallocations', 'Utilisation (%)', 'Overall reached', 'Critical reached'],
    rows.map(r => [
      payload.scenarios[r.scenario] ?? r.scenario,
      payload.strategies[r.strategy] ?? r.strategy,
      fmt(r.weightedDelay),
      fmt(r.averageResponseMinutes),
      fmt(r.criticalResponseMinutes),
      fmt(r.unassigned),
      fmt(r.meanNotReached),
      fmt(r.reallocations),
      fmt(r.utilisationPercent),
      formatCoverage(r.totalResponded, r.totalIncidents),
      formatCoverage(r.totalCriticalResponded, r.totalCritical)
    ]),
    cells => String(cells[1]).includes('Dynamic')
  );
}

function renderAblationView() {
  const ds = payload.datasets.ablation;
  if (!ds.available) return renderEmptyState('ablation');
  el('analyticsContent').hidden = false;
  el('emptyStateContainer').hidden = true;

  const scenKey = el('scenarioSelect').value;
  const metricKey = el('metricSelect').value;
  const meta = METRIC_META[metricKey];
  const useMedian = el('variabilitySelect').value === 'iqr';
  const rows = scenKey === 'all' ? ds.rows : ds.rows.filter(r => r.scenario === scenKey);
  const first = rows[0];

  el('kpiRuns').textContent = String(rows.reduce((s, r) => s + r.runs, 0));
  el('kpiRunsSub').textContent = scenKey === 'all' ? '3 variants × 4 scenarios × 30 seeds (120 new)' : '3 paired variants × 30 seeds';
  el('kpiSeeds').textContent = `${first.startSeed}–${first.endSeed}`;
  el('kpiSeedsSub').textContent = `${first.runs} seeds per variant`;
  el('kpiScenario').textContent = scenKey === 'all' ? 'All 4 scenarios' : payload.scenarios[scenKey];
  el('kpiScenarioSub').textContent = scenKey === 'all' ? 'Paired ablation study' : `${first.fleetSize} ambulances · ${first.horizonMinutes} min`;
  el('kpiReference').textContent = 'Original DCR baseline';
  el('kpiReferenceSub').textContent = 'Isolates aging vs safeguards';

  setCallout(
    'Mixed findings: Under High Demand, Aging Only (no safeguards/cap) doubles reallocations (3.23 → 6.43), drops critical coverage from 119/119 (100%) to 114/119 (95.8%), and worsens critical response (19.30 → 23.05 min). Adding Safeguards recovers critical response (15.70 min) and lowers fixed-weight delay (4,894.00 → 4,796.31), yet still leaves 2 critical calls unreached (117/119) and lowers overall reach (289/840 vs 302/840). Low-priority coverage remains near zero (3–5/192).'
  );

  el('chartsGrid').classList.remove('single-col');
  el('secondaryChartPanel').hidden = false;

  if (scenKey === 'all') {
    el('mainChartTitle').textContent = `Ablation: ${meta.label} across scenarios`;
    el('mainChartSubtitle').textContent = `Original DCR vs Aging Only vs Aging + Safeguards (${meta.unit}).`;
    const series = Object.entries(payload.ablationVariants).map(([k, label]) => ({
      key: k,
      label: k === 'original' ? 'Original DCR' : k === 'aging_only' ? 'Aging Only' : 'Aging + Safeguards',
      color: ABLATION_COLORS[k]
    }));
    const groups = Object.entries(payload.scenarios).map(([sKey, sLabel]) => ({
      label: sLabel.split(' · ')[0],
      values: series.map(s => {
        const m = ds.rows.find(r => r.scenario === sKey && r.variant === s.key);
        return m ? metricDisplayValue(m, metricKey) : null;
      })
    }));
    renderGroupedBarChart(el('mainChartHost'), { groups, series, unit: meta.unit });
    setLegend(el('mainChartLegend'), series);
  } else {
    el('mainChartTitle').textContent = `Ablation: ${meta.label} · ${payload.scenarios[scenKey]}`;
    el('mainChartSubtitle').textContent = `${useMedian ? 'Median with Q25–Q75 IQR' : 'Mean ± 1 SD'} across ${first.runs} paired seeds (${meta.unit}).`;
    const items = rows.map(r => {
      let center = metricDisplayValue(r, metricKey);
      let low = null;
      let high = null;
      if (meta.hasDist && center !== null) {
        if (useMedian && r[`${metricKey}Median`] !== null) {
          center = r[`${metricKey}Median`];
          const halfIqr = (r[`${metricKey}Iqr`] ?? 0) / 2;
          low = center - halfIqr;
          high = center + halfIqr;
        } else if (r[`${metricKey}Sd`] !== null) {
          low = center - r[`${metricKey}Sd`];
          high = center + r[`${metricKey}Sd`];
        }
      }
      const short = r.variant === 'original' ? 'Original' : r.variant === 'aging_only' ? 'Aging Only' : 'Aging + Safeguards';
      return {
        label: r.variantLabel,
        shortLabel: short,
        value: center,
        low,
        high,
        isDefault: r.variant === 'aging_safeguards',
        valueText: center === null ? 'N/A' : meta.isPctRatio ? `${center.toFixed(1)}%` : fmt(center, meta.decimals),
        color: ABLATION_COLORS[r.variant],
        tooltipLines: [
          r.variantLabel,
          `${useMedian ? 'Median' : 'Mean'}: ${center === null ? 'N/A' : fmt(center, meta.decimals)} ${meta.unit}`,
          `Δ vs Original: ${r.variant === 'original' ? 'baseline' : fmt(r.deltaWeightedDelay)} WD`,
          `Critical: ${formatCoverage(r.totalCriticalResponded, r.totalCritical)} · Low: ${formatCoverage(r.totalLowResponded, r.totalLow)}`
        ]
      };
    });
    renderBarChart(el('mainChartHost'), { items, unit: meta.unit, showErrorBars: meta.hasDist });
    setLegend(el('mainChartLegend'), [
      { label: 'Original DCR', color: ABLATION_COLORS.original },
      { label: 'Aging Only (no safeguards)', color: ABLATION_COLORS.aging_only },
      { label: 'Aging + Safeguards (V2)', color: ABLATION_COLORS.aging_safeguards }
    ]);
  }

  el('secondaryChartTitle').textContent = 'Coverage by priority (%)';
  el('secondaryChartSubtitle').textContent = scenKey === 'all' ? 'Aggregated across all 4 scenarios.' : `Priority reach rates in ${payload.scenarios[scenKey]}.`;
  const agg = variantKey => {
    const sub = rows.filter(r => r.variant === variantKey);
    const sum = k => sub.reduce((s, r) => s + r[k], 0);
    return {
      crit: [sum('totalCriticalResponded'), sum('totalCritical')],
      high: [sum('totalHighResponded'), sum('totalHigh')],
      med: [sum('totalMediumResponded'), sum('totalMedium')],
      low: [sum('totalLowResponded'), sum('totalLow')]
    };
  };
  const vKeys = ['original', 'aging_only', 'aging_safeguards'];
  const vStats = vKeys.map(agg);
  const pct = ([a, b]) => b ? (a / b) * 100 : null;
  renderGroupedBarChart(el('secondaryChartHost'), {
    groups: [
      { label: 'Critical', values: vStats.map(s => pct(s.crit)), notes: vStats.map(s => `${s.crit[0]}/${s.crit[1]}`) },
      { label: 'High', values: vStats.map(s => pct(s.high)), notes: vStats.map(s => `${s.high[0]}/${s.high[1]}`) },
      { label: 'Medium', values: vStats.map(s => pct(s.med)), notes: vStats.map(s => `${s.med[0]}/${s.med[1]}`) },
      { label: 'Low', values: vStats.map(s => pct(s.low)), notes: vStats.map(s => `${s.low[0]}/${s.low[1]}`) }
    ],
    series: [
      { label: 'Original DCR', color: ABLATION_COLORS.original },
      { label: 'Aging Only', color: ABLATION_COLORS.aging_only },
      { label: 'Aging + Safeguards', color: ABLATION_COLORS.aging_safeguards }
    ],
    unit: '%'
  });
  setLegend(el('secondaryChartLegend'), [
    { label: 'Original DCR', color: ABLATION_COLORS.original },
    { label: 'Aging Only', color: ABLATION_COLORS.aging_only },
    { label: 'Aging + Safeguards', color: ABLATION_COLORS.aging_safeguards }
  ]);

  el('tableHeading').textContent = 'Ablation comparison table';
  el('tableSubtitle').textContent = 'Values from results/ablation-summary.csv; deltas are relative to Original DCR.';
  renderTable(
    ['Scenario', 'Variant', 'Fixed-weight delay', 'Δ WD', 'Mean resp (min)', 'Crit resp (min)', 'Low resp (min)', 'Max wait (mean / max)', 'Critical cov', 'Low cov', 'Realloc / Vol disp / Max div'],
    rows.map(r => [
      payload.scenarios[r.scenario] ?? r.scenario,
      r.variantLabel,
      `${fmt(r.weightedDelay)} ± ${fmt(r.weightedDelaySd)}`,
      r.variant === 'original' ? 'baseline' : deltaNode(r.deltaWeightedDelay, true),
      fmt(r.averageResponseMinutes),
      fmt(r.criticalResponseMinutes),
      r.lowResponseMinutes === null ? '— (0 reached)' : fmt(r.lowResponseMinutes),
      `${fmt(r.maxWaitingMinutes)} / ${fmt(r.overallMaxWaitingMinutes)}`,
      formatCoverage(r.totalCriticalResponded, r.totalCritical),
      formatCoverage(r.totalLowResponded, r.totalLow),
      `${fmt(r.reallocations)} / ${fmt(r.meanVoluntaryDisplacements)} / ${r.maxIncidentDisplacements}`
    ]),
    cells => String(cells[1]).includes('Safeguards')
  );
}

function renderSensitivityView() {
  const ds = payload.datasets.sensitivity;
  if (!ds.available) return renderEmptyState('sensitivity');
  el('analyticsContent').hidden = false;
  el('emptyStateContainer').hidden = true;

  const paramKey = el('parameterSelect').value;
  const scenKey = el('scenarioSelect').value;
  const metricKey = el('metricSelect').value;
  const useMedian = el('variabilitySelect').value === 'iqr';
  const sweepMeta = payload.sweeps.find(s => s.parameter === paramKey);
  const meta = METRIC_META[metricKey];
  const manifest = payload.manifest;

  const paramRows = ds.rows.filter(r => r.parameter === paramKey);
  const rows = scenKey === 'all' ? paramRows : paramRows.filter(r => r.scenario === scenKey);
  const first = rows[0];

  el('kpiRuns').textContent = manifest ? `${manifest.counts.sensitivityExecutedRuns.toLocaleString()} total` : String(ds.rows.length * 30);
  el('kpiRunsSub').textContent = manifest
    ? `${manifest.counts.sensitivityUniqueConfigs} unique configs (${manifest.counts.sensitivitySweepEntries} sweep pts deduplicated)`
    : 'One-factor-at-a-time sweep';
  el('kpiSeeds').textContent = `${first.startSeed}–${first.endSeed}`;
  el('kpiSeedsSub').textContent = `${first.runs} seeds per setting & scenario`;
  el('kpiScenario').textContent = scenKey === 'all' ? 'All 4 scenarios' : payload.scenarios[scenKey];
  el('kpiScenarioSub').textContent = scenKey === 'all' ? 'Small multiples on right' : `${first.fleetSize} ambulances · ${first.horizonMinutes} min`;
  el('kpiReference').textContent = `${sweepMeta.label}: ${sweepMeta.defaultValue}`;
  el('kpiReferenceSub').textContent = 'Default safeguarded V2 setting';

  const exclusionNote = sweepMeta.excluded?.length
    ? ` Excluded value: ${sweepMeta.excluded.map(e => `"${e.value}" (${e.reason})`).join('; ')}`
    : '';
  setCallout(
    `One-factor-at-a-time sweep varying ${sweepMeta.label} from safeguarded defaults (α=0.1, P=5, maxDiv=2, critDelay=2, cap=9, weights=(10,5,3,1)).${exclusionNote} Fixed reference weights (10,5,3,1) are always used to score weighted delay.`,
    'info'
  );

  el('chartsGrid').classList.remove('single-col');
  el('secondaryChartPanel').hidden = false;

  const displayScenario = scenKey === 'all' ? 'high' : scenKey;
  const primaryRows = paramRows.filter(r => r.scenario === displayScenario);

  el('mainChartTitle').textContent = `${sweepMeta.label} → ${meta.label} (${payload.scenarios[displayScenario]})`;
  el('mainChartSubtitle').textContent = sweepMeta.kind === 'numeric'
    ? `${useMedian ? 'Median & IQR' : 'Mean ± 1 SD'} band across ${first.runs} seeds. Dashed lines mark the default (${sweepMeta.defaultValue}).`
    : `Categorical sweep across ${first.runs} seeds. Highlighted bar marks default ${sweepMeta.defaultValue}.`;

  if (sweepMeta.kind === 'numeric') {
    const points = primaryRows.map(r => {
      let val = metricDisplayValue(r, metricKey);
      let bandLow = null;
      let bandHigh = null;
      if (meta.hasDist && val !== null) {
        if (useMedian && r[`${metricKey}Median`] !== null) {
          val = r[`${metricKey}Median`];
          const half = (r[`${metricKey}Iqr`] ?? 0) / 2;
          bandLow = val - half;
          bandHigh = val + half;
        } else if (r[`${metricKey}Sd`] !== null) {
          bandLow = val - r[`${metricKey}Sd`];
          bandHigh = val + r[`${metricKey}Sd`];
        }
      }
      return {
        x: Number(r.numericValue),
        value: val,
        bandLow,
        bandHigh,
        isDefault: Boolean(r.isDefault),
        valueText: val === null ? 'N/A' : meta.isPctRatio ? `${val.toFixed(1)}%` : fmt(val, meta.decimals),
        tooltipLines: [
          `${sweepMeta.label} = ${r.settingValue}${r.isDefault ? ' (Default)' : ''}`,
          `${meta.label}: ${val === null ? 'N/A (0 reached)' : fmt(val, meta.decimals)} ${meta.unit}`,
          `Δ vs Default: ${r.isDefault ? '0' : fmt(r.deltaWeightedDelay)} WD (${r.isDefault ? '0%' : fmt(r.pctWeightedDelayImprovement, 2) + '%'})`,
          `Crit: ${formatCoverage(r.totalCriticalResponded, r.totalCritical)} · Low: ${formatCoverage(r.totalLowResponded, r.totalLow)}`
        ]
      };
    });
    renderSensitivityLineChart(el('mainChartHost'), {
      points,
      xLabel: `${sweepMeta.label} (${sweepMeta.unit})`,
      unit: meta.unit,
      showBand: meta.hasDist
    });
    setLegend(el('mainChartLegend'), [
      { label: `${useMedian ? 'Median' : 'Mean'} trajectory`, color: '#0e7490' },
      { label: `Default (${sweepMeta.defaultValue})`, color: '#184abb' },
      { label: 'Default baseline reference', dashed: true }
    ]);
  } else {
    const defRow = primaryRows.find(r => r.isDefault);
    const items = primaryRows.map(r => {
      const val = metricDisplayValue(r, metricKey);
      const sd = meta.hasDist && r[`${metricKey}Sd`] !== null ? r[`${metricKey}Sd`] : null;
      return {
        label: r.settingValue,
        shortLabel: r.settingValue,
        subLabel: r.isDefault ? 'Default' : undefined,
        value: val,
        low: val !== null && sd !== null ? val - sd : null,
        high: val !== null && sd !== null ? val + sd : null,
        isDefault: Boolean(r.isDefault),
        color: r.isDefault ? '#184abb' : '#0e7490',
        valueText: val === null ? 'N/A' : meta.isPctRatio ? `${val.toFixed(1)}%` : fmt(val, meta.decimals),
        tooltipLines: [
          `Weights ${r.settingValue}${r.isDefault ? ' (Default)' : ''}`,
          `${meta.label}: ${val === null ? 'N/A' : fmt(val, meta.decimals)} ${meta.unit}`,
          `Critical: ${formatCoverage(r.totalCriticalResponded, r.totalCritical)} · Low: ${formatCoverage(r.totalLowResponded, r.totalLow)}`
        ]
      };
    });
    renderBarChart(el('mainChartHost'), {
      items,
      unit: meta.unit,
      showErrorBars: meta.hasDist,
      horizontalRef: defRow ? metricDisplayValue(defRow, metricKey) : null
    });
    setLegend(el('mainChartLegend'), [
      { label: `Default ${sweepMeta.defaultValue}`, color: '#184abb' },
      { label: 'Alternative weight tuple', color: '#0e7490' }
    ]);
  }

  // Secondary panel: 4-scenario small-multiples grid
  el('secondaryChartTitle').textContent = `All scenarios · ${sweepMeta.label}`;
  el('secondaryChartSubtitle').textContent = `Comparing ${meta.label} across all four scenarios.`;
  const grid = document.createElement('div');
  grid.className = 'small-multiples';
  for (const [sKey, sLabel] of Object.entries(payload.scenarios)) {
    const card = document.createElement('div');
    card.className = 'mini-chart';
    const h4 = document.createElement('h4');
    h4.textContent = sLabel;
    const miniHost = document.createElement('div');
    miniHost.className = 'chart-host';
    card.append(h4, miniHost);
    const sRows = paramRows.filter(r => r.scenario === sKey);
    if (sweepMeta.kind === 'numeric') {
      renderSensitivityLineChart(miniHost, {
        points: sRows.map(r => ({
          x: Number(r.numericValue),
          value: metricDisplayValue(r, metricKey),
          bandLow: null,
          bandHigh: null,
          isDefault: Boolean(r.isDefault)
        })),
        xLabel: '',
        unit: '',
        width: 310,
        height: 165,
        showBand: false,
        compact: true
      });
    } else {
      renderBarChart(miniHost, {
        items: sRows.map(r => ({
          label: r.settingValue,
          shortLabel: r.settingValue.replace(/[()]/g, ''),
          value: metricDisplayValue(r, metricKey),
          isDefault: Boolean(r.isDefault),
          color: r.isDefault ? '#184abb' : '#0e7490',
          valueText: formatMetric(r, metricKey).replace(' (0 reached)', '')
        })),
        width: 310,
        height: 165
      });
    }
    grid.append(card);
  }
  el('secondaryChartHost').replaceChildren(grid);
  el('secondaryChartLegend').replaceChildren();

  el('tableHeading').textContent = `${sweepMeta.label} sweep results`;
  el('tableSubtitle').textContent = 'Values from results/sensitivity-summary.csv; baseline differences are paired against the shared safeguarded default.';
  const metricRunsKey = metricKey === 'criticalResponseMinutes' ? 'criticalResponseRuns'
    : metricKey === 'lowResponseMinutes' ? 'lowResponseRuns' : 'responseRuns';
  renderTable(
    ['Scenario', 'Setting', 'Mean ± SD', 'Median (IQR)', 'Δ WD vs Default', '% WD gain', 'Contributing runs', 'Critical cov', 'Low cov', 'Reallocations'],
    rows.map(r => {
      const val = metricDisplayValue(r, metricKey);
      const sd = meta.hasDist && r[`${metricKey}Sd`] !== null ? r[`${metricKey}Sd`] : null;
      const med = meta.hasDist && r[`${metricKey}Median`] !== null ? r[`${metricKey}Median`] : null;
      const iqr = meta.hasDist && r[`${metricKey}Iqr`] !== null ? r[`${metricKey}Iqr`] : null;
      const settingBadge = document.createElement('span');
      settingBadge.textContent = r.settingValue + ' ';
      if (r.isDefault) {
        const b = document.createElement('span');
        b.className = 'badge';
        b.textContent = 'Default';
        settingBadge.append(b);
      }
      return [
        payload.scenarios[r.scenario] ?? r.scenario,
        { node: settingBadge },
        val === null ? '— (0 reached)' : sd !== null ? `${fmt(val, meta.decimals)} ± ${fmt(sd, meta.decimals)}` : formatMetric(r, metricKey),
        med !== null ? `${fmt(med, meta.decimals)} (${fmt(iqr, meta.decimals)})` : '—',
        r.isDefault ? 'default' : deltaNode(r.deltaWeightedDelay, true),
        r.isDefault ? '0.00%' : deltaNode(r.pctWeightedDelayImprovement, false, '%'),
        `${r[metricRunsKey] ?? r.runs} / ${r.runs}`,
        formatCoverage(r.totalCriticalResponded, r.totalCritical),
        formatCoverage(r.totalLowResponded, r.totalLow),
        fmt(r.reallocations)
      ];
    }),
    cells => cells[4] === 'default'
  );
}

function renderValidationView() {
  const ds = payload.datasets.validation;
  if (!ds.available) return renderEmptyState('validation');
  el('analyticsContent').hidden = false;
  el('emptyStateContainer').hidden = true;

  const scenKey = el('scenarioSelect').value;
  const metricKey = el('metricSelect').value;
  const meta = METRIC_META[metricKey];
  const rows = scenKey === 'all' ? ds.rows : ds.rows.filter(r => r.scenario === scenKey);
  const first = rows[0];
  const candidates = [...new Map(ds.rows.map(r => [r.candidateId, r.label])).entries()];

  el('kpiRuns').textContent = String(rows.reduce((s, r) => s + r.runs, 0));
  el('kpiRunsSub').textContent = `${candidates.length} configuration(s) on held-out seeds`;
  el('kpiSeeds').textContent = `${first.startSeed}–${first.endSeed}`;
  el('kpiSeedsSub').textContent = 'Unused out-of-sample seeds';
  el('kpiScenario').textContent = scenKey === 'all' ? 'All 4 scenarios' : payload.scenarios[scenKey];
  el('kpiScenarioSub').textContent = first.selectionNote || 'Out-of-sample check';
  el('kpiReference').textContent = candidates[1]?.[1] ?? candidates[0][1];
  el('kpiReferenceSub').textContent = 'Compared against safeguarded default';

  setCallout(
    'Held-out validation (seeds 2001–2030): Although α = 0 achieved slightly lower mean weighted delay on training seeds 1001–1030 (+1.20%), it did not uniformly hold out-of-sample — Normal (393.25 vs 393.18) and Breakdown (468.23 vs 464.67) were marginally worse, while High Demand low-priority reach dropped from 5/203 to 2/203. One-factor sweeps do not capture multi-parameter interactions.'
  );

  el('chartsGrid').classList.add('single-col');
  el('secondaryChartPanel').hidden = true;

  el('mainChartTitle').textContent = `Held-out validation · ${meta.label}`;
  el('mainChartSubtitle').textContent = `Unused seeds ${first.startSeed}–${first.endSeed} (${meta.unit}).`;
  const series = candidates.map(([id, label], i) => ({ key: id, label, color: VALIDATION_COLORS[i % VALIDATION_COLORS.length] }));
  const groups = (scenKey === 'all' ? Object.entries(payload.scenarios) : [[scenKey, payload.scenarios[scenKey]]]).map(([sKey, sLabel]) => ({
    label: sLabel.split(' · ')[0],
    values: series.map(s => {
      const m = ds.rows.find(r => r.scenario === sKey && r.candidateId === s.key);
      return m ? metricDisplayValue(m, metricKey) : null;
    })
  }));
  renderGroupedBarChart(el('mainChartHost'), { groups, series, unit: meta.unit, width: 920, height: 340 });
  setLegend(el('mainChartLegend'), series);

  el('tableHeading').textContent = 'Held-out validation table (seeds 2001–2030)';
  el('tableSubtitle').textContent = 'Values from results/validation-summary.csv.';
  renderTable(
    ['Scenario', 'Configuration', 'Fixed-weight delay', 'Δ WD vs Default', '% WD gain', 'Mean response (min)', 'Critical response (min)', 'Max wait (min)', 'Critical cov', 'Low cov'],
    rows.map(r => [
      payload.scenarios[r.scenario] ?? r.scenario,
      r.label,
      `${fmt(r.weightedDelay)} ± ${fmt(r.weightedDelaySd)}`,
      r.candidateId === 'default' ? 'default' : deltaNode(r.deltaWeightedDelay, true),
      r.candidateId === 'default' ? '0.00%' : deltaNode(r.pctWeightedDelayImprovement, false, '%'),
      fmt(r.averageResponseMinutes),
      fmt(r.criticalResponseMinutes),
      fmt(r.maxWaitingMinutes),
      formatCoverage(r.totalCriticalResponded, r.totalCritical),
      formatCoverage(r.totalLowResponded, r.totalLow)
    ]),
    cells => cells[3] === 'default'
  );
}

function renderActiveTab() {
  if (!payload) return;
  el('parameterFilter').hidden = activeTab !== 'sensitivity';
  el('variabilityFilter').hidden = !['ablation', 'sensitivity'].includes(activeTab);

  populateSelect(el('scenarioSelect'), [
    ...Object.entries(payload.scenarios),
    ['all', 'All scenarios']
  ], activeTab === 'sensitivity' ? 'high' : 'high');

  const metricEntries = TAB_METRICS[activeTab].map(k => [k, `${METRIC_META[k].label} (${METRIC_META[k].unit})`]);
  populateSelect(el('metricSelect'), metricEntries, 'weightedDelay');

  if (activeTab === 'sensitivity') {
    populateSelect(el('parameterSelect'), payload.sweeps.map(s => [s.parameter, s.label]), 'agingFactor');
  }

  updateDownloadLinks();
  if (activeTab === 'baseline') renderBaselineView();
  else if (activeTab === 'ablation') renderAblationView();
  else if (activeTab === 'sensitivity') renderSensitivityView();
  else renderValidationView();
}

function switchTab(nextTab) {
  activeTab = nextTab;
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.setAttribute('aria-selected', btn.dataset.tab === nextTab ? 'true' : 'false');
  }
  renderActiveTab();
}

async function init() {
  try {
    const res = await fetch('/api/analytics');
    if (!res.ok) throw new Error('Failed to load analytics data.');
    payload = await res.json();
    if (!payload.datasets.validation.available) {
      el('tabValidation').hidden = true;
    }
    switchTab('baseline');
  } catch (err) {
    el('analyticsContent').hidden = true;
    el('emptyStateContainer').hidden = false;
    el('emptyStateContainer').textContent = err.message;
  }
}

for (const btn of document.querySelectorAll('.tab-btn')) {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
}
for (const id of ['scenarioSelect', 'metricSelect', 'parameterSelect', 'variabilitySelect']) {
  el(id).addEventListener('change', renderActiveTab);
}

init();

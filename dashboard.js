const get = id => document.getElementById(id);
let updateMap;
let configured = false;
let version = 0;
let sending = false;
let pollInFlight = false;
let lastState;
let experiments;
let loadingExperiments = false;
let keyComparisonRun;

function format(value) {
  return value === null || value === undefined ? '—' : value.toFixed(2);
}

function statusLabel(status) {
  return status.toLowerCase().replaceAll('_', ' ');
}

function options(id, entries) {
  get(id).replaceChildren(...Object.entries(entries).map(([value, label]) => new Option(label, value)));
}

function setLocation(latitude, longitude) {
  get('latitude').value = latitude.toFixed(6);
  get('longitude').value = longitude.toFixed(6);
}

function allowsManualEvents(state) {
  return state.simulationMode === 'manual' && !state.guided?.presentation && state.guided?.phase !== 'setup' && state.mode !== 'finished';
}

function renderMode(state) {
  const manual = state.simulationMode === 'manual';
  get('manualMode').setAttribute('aria-pressed', manual);
  get('automaticMode').setAttribute('aria-pressed', !manual);
  get('manualMode').disabled = sending;
  get('automaticMode').disabled = sending;
  get('modeHelp').textContent = manual
    ? 'Manual presets start with no incidents. Report calls and control ambulance availability yourself.'
    : 'A seeded scenario reports incidents as time advances. Compare strategies below. Changing mode starts a fresh run.';
  get('manualScenarioSetting').hidden = !manual;
  get('manualScenario').disabled = sending;
  get('manualScenarioInfo').hidden = !manual;
  get('scenarioSetting').hidden = manual;
  get('scenario').disabled = sending;
  get('automaticScenarioInfo').hidden = manual;
  get('incidentForm').hidden = !manual;
  get('guidedPanel').hidden = !manual;
  get('starvationPanel').hidden = !manual;
  get('availabilityHeading').hidden = !manual;
  get('evaluation').hidden = manual;
  get('comparisonLink').hidden = manual;
  const starvation = state.guided?.kind === 'starvation';
  const phase = starvation ? null : state.guided?.phase;
  get('starvationBaselineBtn').disabled = sending || phase === 'setup';
  get('starvationAgingBtn').disabled = sending || !starvation || state.guided.enabled;
  get('starvationStatus').textContent = !starvation
    ? 'Compare the same critical call stream at minute 5. Review repeated diversions, then replay with aging and safeguards.'
    : state.guided.enabled
      ? 'Aging replay: at minute 5 the older critical call has weight 10 + 0.1 × 5 = 10.5. The two-diversion safeguard blocks its third diversion, even though switching is cheaper. New critical calls wait longer. Open Dispatch decisions, or Resume to follow the outcome.'
      : 'Original policy: at minute 5, STARVE-OLD has lost its ambulance three times and is still waiting. Its report time remains minute 0. Select Replay with aging to compare identical reports, locations, fleet and service times.';
  const guide = get('guideStatus');
  const choice = state.lastDecision?.candidate;
  let guideText = 'Start a fresh example with three busy ambulances. The clock pauses when a critical call triggers a reassessment.';
  if (phase === 'setup') {
    guideText = 'Three ambulances are on their way to low-priority calls. The critical call arrives at simulated minute 2.';
  } else if (phase === 'review') {
    guideText = state.lastDecision?.shouldReallocate
      ? `Paused at minute 2. ${choice.redirectedResourceId} diverted to critical call ${choice.targetIncidentId}. Its original call is pending. Select Resume to continue.`
      : 'Paused at the critical call. See Dispatch decisions for the reassessment.';
  } else if (phase === 'follow-through') {
    guideText = 'Follow the diverted ambulance and the remaining calls on the map.';
  }
  if (guide.textContent !== guideText) guide.textContent = guideText;
  get('guideDecisionLink').hidden = phase !== 'review';
  get('guidedDemoBtn').disabled = sending || phase === 'setup';
  get('playback').disabled = phase === 'setup';
  renderPresentation(state);
}

function renderPresentation(state) {
  const demo = state.guided?.presentation ? state.guided : null;
  const active = Boolean(demo);
  get('starvationFocus').hidden = !active;
  get('starvationStage').hidden = !active;
  get('starvationSettings').hidden = !active;
  get('guideMapLegend').hidden = !active;
  get('starvationKeyComparison').hidden = !active;
  get('guidedControlsNote').hidden = !active;
  get('simulationControlsHeading').textContent = active ? 'Guided decision' : 'Simulation controls';
  get('ordinaryPlayback').hidden = active;
  get('playbackSetting').hidden = active;
  get('settingsForm').hidden = active;
  get('starvationComparison').hidden = !demo?.comparison;
  get('starvationExample').disabled = sending || active;
  get('starvationVariant').disabled = sending || active;
  get('starvationNextBtn').disabled = sending || !active || demo.phase === 'complete';
  get('starvationNextInlineBtn').disabled = get('starvationNextBtn').disabled;
  get('starvationPlayBtn').disabled = get('starvationNextBtn').disabled || demo?.phase === 'playing';
  get('starvationPlayInlineBtn').disabled = get('starvationPlayBtn').disabled;
  for (const id of ['starvationOriginalBtn', 'starvationAgingOnlyBtn', 'starvationRestartBtn', 'starvationExitBtn']) get(id).disabled = sending || !active;
  if (!active) {
    if (state.guided?.kind !== 'starvation') {
      get('starvationStatus').textContent = 'Start after your manual demonstration. Play to Next Event follows the ambulance and pauses automatically; Next Event skips straight to the same event.';
    }
    return;
  }
  get('starvationBaselineBtn').disabled = sending;
  get('starvationAgingBtn').disabled = sending;
  get('guidedDemoBtn').disabled = true;
  get('playback').disabled = true;
  get('incidentForm').hidden = true;
  get('starvationExample').value = demo.example;
  get('starvationVariant').value = demo.variant;
  get('starvationStage').textContent = `${demo.exampleLabel} · ${demo.variantLabel} · Step ${demo.stepNumber}${demo.atKeyDecision ? ' · KEY DECISION' : ''}`;
  get('starvationStatus').textContent = demo.eventText;
  get('starvationSettings').textContent = `${demo.input.averageSpeed} km/h · switching penalty ${demo.input.switchingPenalty} · ${state.aging.enabled ? `aging factor ${state.aging.factor} / min` : 'aging disabled'} · ${state.aging.enabled && state.aging.safeguards ? 'additional safeguards enabled' : 'additional starvation safeguards disabled'} · active patient service always protected`;
  const focus = demo.focus;
  const calculation = focus.calculation;
  const mechanismLabels = { none: 'Initial allocation', cost: 'Cost decision', aging: 'Aging changes the cost decision', safeguard: 'Safeguard overrides cheaper switch' };
  get('focusStage').textContent = `Stage ${demo.stage.number} — ${demo.stage.title}`;
  get('focusStageHelp').textContent = demo.stage.description;
  get('demoProgress').hidden = !demo.playback;
  get('demoProgress').value = demo.playback?.progress ?? 0;
  const destination = state.resources[0]?.assignedIncidentId ?? 'Unassigned';
  get('focusBefore').textContent = demo.reassessment?.beforeId ?? destination;
  get('focusAfter').textContent = demo.reassessment?.afterId ?? (demo.reassessment ? 'Unassigned' : 'Awaiting reassessment');
  get('focusDirection').textContent = demo.routeChange;
  get('focusDirection').dataset.changed = String(Boolean(demo.reassessment?.changed));
  get('focusHeading').textContent = `Original incident · ${demo.originalIncidentId}`;
  get('focusDestination').textContent = focus.destination;
  const values = {
    focusStatus: statusLabel(focus.status), focusWait: format(focus.waitingMinutes),
    focusDiversions: String(focus.originalDiversions), focusResponse: format(focus.observedResponseMinutes),
    focusBase: format(calculation.baseWeight), focusFactor: format(calculation.agingFactor), focusWeight: format(calculation.effectiveWeight),
    focusDecision: `${focus.action} · ${mechanismLabels[focus.mechanism]}`, focusStay: format(focus.stayCost), focusSwitch: format(focus.switchCost)
  };
  for (const [id, value] of Object.entries(values)) get(id).textContent = value;
  get('focusFormula').textContent = `${format(calculation.effectiveWeight)} = ${format(calculation.baseWeight)} + ${format(calculation.agingFactor)} × ${format(calculation.waitingMinutes)}`;
  get('focusCostTime').textContent = focus.decisionAt === null ? 'Waiting for the first candidate cost comparison.'
    : `Destinations, formula and predicted costs: reassessment at T+${format(focus.decisionAt)} min. Elapsed wait and current destination update live.`;
  get('focusReason').textContent = focus.reason;
  get('focusReason').dataset.mechanism = focus.mechanism;
  get('focusDecision').dataset.mechanism = focus.mechanism;
  get('keyComparisonTime').textContent = `· minute ${demo.keyAt}`;
  const comparisonRun = `${demo.runId}:${demo.example}:${demo.variant}`;
  if (keyComparisonRun !== comparisonRun) get('keyComparisonCards').replaceChildren(...demo.keyComparison.map(result => {
    const card = document.createElement('article');
    card.className = 'demo-card' + (result.variant === demo.variant ? ' demo-current' : '');
    const title = document.createElement('h4');
    title.textContent = { original: 'Original · Without Aging', aging_only: 'Aging Only', full: 'Aging + Safeguards' }[result.variant];
    const costs = document.createElement('p');
    costs.textContent = `Weight ${format(result.weight)} · Stay ${format(result.stayCost)} · Switch ${format(result.switchCost)}`;
    const outcome = document.createElement('strong');
    outcome.textContent = `${result.action} · ${mechanismLabels[result.mechanism]}`;
    outcome.dataset.mechanism = result.mechanism;
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Why this decision?';
    const reason = document.createElement('p');
    reason.textContent = result.reason;
    detail.append(summary, reason);
    card.append(title, costs, outcome, detail);
    return card;
  }));
  keyComparisonRun = comparisonRun;
  if (demo.comparison) {
    get('starvationComparisonInfo').textContent = `${demo.exampleLabel}. All three rows are actual engine replays of identical inputs to minute ${demo.input.horizon}. Key decision: minute ${demo.keyAt}.`;
    renderTable('starvationComparisonRows', demo.comparison, (row, result) => {
      if (result.variant === demo.variant) row.className = 'demo-current';
      cell(row, result.label);
      cell(row, `${result.originalDiversions} / ${result.totalDiversions}`);
      for (const key of ['waitingMinutes', 'observedResponseMinutes', 'keyWeight', 'stayCost', 'switchCost']) cell(row, format(result[key]));
      cell(row, `${result.action} · ${result.keyOutcome} / ${result.finalOutcome}`);
      cell(row, result.reason);
    });
  }
}

function renderScenarioInfo(state) {
  const manual = state.simulationMode === 'manual';
  const guided = manual && state.guided;
  const selectedScenario = get('scenario').value || state.scenario;
  const scenarioInfo = manual ? null : state.config.scenarioDetails?.[selectedScenario] ?? state.scenarioInfo;
  if (manual) {
    const preset = state.config.manualPresets[state.manualScenario];
    get('manualScenarioDescription').textContent = guided
      ? state.guided.kind === 'starvation' ? 'Guided starvation demonstration using one ambulance.' : 'Guided reallocation demonstration using three ambulances.'
      : preset.description;
    get('manualScenarioInstructions').textContent = guided
      ? state.guided.presentation ? 'Use Next Event to pause at each report, arrival and completion.' : state.guided.kind === 'starvation' ? 'Compare the original policy with aging, then resume to follow the calls.' : 'Watch the critical incident trigger a cost-based reassessment, then resume the simulation.'
      : preset.instructions;
    const { incidents } = state;
    const countPriority = priority => incidents.filter(incident => incident.priority === priority).length;
    get('reportedIncidentCount').textContent = String(incidents.length);
    get('criticalIncidentCount').textContent = String(countPriority('CRITICAL'));
    get('highIncidentCount').textContent = String(countPriority('HIGH'));
    get('mediumIncidentCount').textContent = String(countPriority('MEDIUM'));
    get('lowIncidentCount').textContent = String(countPriority('LOW'));
  } else {
    get('automaticScenarioDescription').textContent = scenarioInfo.description;
    get('automaticScenarioMetrics').textContent =
      `${scenarioInfo.generatedIncidents} generated incidents · ${scenarioInfo.fleetSize} ambulances`;
  }
}

function renderSummary(state) {
  const { incidents, resources, mode, clock, horizon, strategy, scenario, config } = state;
  get('availableAmbulances').textContent = resources.filter(r => r.status === 'AVAILABLE').length;
  get('busyAmbulances').textContent = resources.filter(r => r.status === 'EN_ROUTE' || r.assignedIncidentId).length;
  get('unassignedIncidents').textContent = incidents.filter(i => i.status === 'PENDING').length;
  get('completedIncidents').textContent = incidents.filter(i => i.status === 'COMPLETED').length;
  get('clock').textContent = `${format(clock)} / ${horizon} min`;
  get('mode').textContent = mode;
  get('mode').dataset.mode = mode;
  const runLabel = state.guided
    ? 'Guided demo'
    : state.simulationMode === 'manual'
      ? `Manual preset · ${config.manualPresets[state.manualScenario].label}`
      : `Seeded benchmark · ${config.scenarios[scenario]}`;
  get('activeRun').textContent = `${runLabel} · ${config.strategies[strategy]}${state.aging?.enabled ? ' · aging enabled' : ''}`;
  get('runSimulationBtn').disabled = Boolean(state.guided?.presentation) || mode !== 'ready';
  get('pauseSimulationBtn').disabled = Boolean(state.guided?.presentation) || mode !== 'running';
  get('resumeSimulationBtn').disabled = Boolean(state.guided?.presentation) || mode !== 'paused';
  get('addIncidentBtn').disabled = !allowsManualEvents(state);
}

function cell(row, text) {
  const element = row.insertCell();
  element.textContent = text;
  return element;
}

function statusCell(row, status) {
  const badge = document.createElement('span');
  badge.className = `status-badge status-${status.toLowerCase()}`;
  badge.textContent = statusLabel(status);
  cell(row, '').append(badge);
}

function renderTable(id, items, renderRow, empty, colspan) {
  const tbody = get(id);
  const rows = document.createElement('tbody');
  for (const item of items) renderRow(rows.insertRow(), item);
  if (!items.length) {
    const placeholder = cell(rows.insertRow(), empty);
    placeholder.colSpan = colspan;
    placeholder.className = 'muted';
  }
  tbody.replaceChildren(...rows.rows);
}

function renderAmbulanceTable(state) {
  const { resources, simulationMode } = state;
  const manual = simulationMode === 'manual';
  const enabled = allowsManualEvents(state);
  const tbody = get('ambulanceTableBody');
  const signature = JSON.stringify([manual, enabled, resources.map(r => [r.id, r.status, r.assignedIncidentId])]);
  if (tbody.dataset.signature === signature) return;
  tbody.dataset.signature = signature;
  renderTable('ambulanceTableBody', resources, (row, resource) => {
    cell(row, resource.id);
    statusCell(row, resource.status);
    cell(row, resource.assignedIncidentId ?? '—');
    if (!manual) return;
    const button = document.createElement('button');
    const available = resource.status === 'UNAVAILABLE';
    button.textContent = available ? 'Restore' : 'Break down';
    button.setAttribute('aria-label', `${button.textContent} ${resource.id}`);
    button.disabled = !enabled;
    button.addEventListener('click', () => send({ action: 'availability', resourceId: resource.id, available }));
    cell(row, '').append(button);
  }, 'No ambulances', manual ? 4 : 3);
}

function renderIncidentTable({ incidents, aging, guided }) {
  get('agingIncidentHeading').hidden = !aging?.enabled;
  const tbody = get('incidentTableBody');
  const signature = JSON.stringify([incidents, aging?.enabled, guided?.originalIncidentId]);
  if (tbody.dataset.signature === signature) return;
  tbody.dataset.signature = signature;
  renderTable('incidentTableBody', incidents.slice().reverse(), (row, incident) => {
    if (incident.id === guided?.originalIncidentId) row.className = 'original-incident-row';
    cell(row, incident.id);
    statusCell(row, incident.priority);
    statusCell(row, incident.status);
    cell(row, incident.assignedResourceId ?? '—');
    cell(row, incident.responseAt === null ? '—' : format(incident.responseAt - incident.arrivalTime));
    if (aging?.enabled) {
      const s = incident.scheduling;
      cell(row, s ? `${s.baseWeight} + ${s.agingFactor} × ${format(s.waitingMinutes)} = ${format(s.rawWeight)}${s.capped ? ` → ${format(s.effectiveWeight)} (capped)` : ''}${incident.responseAt !== null ? ' · reached' : ''}` : '—');
    }
  }, 'No incidents reported', aging?.enabled ? 6 : 5);
}

function allocationExplanation(event) {
  if (event.reassigned) return 'The cost comparison approved this assignment change.';
  if (event.scheduling) return `This is the nearest free ambulance for the waiting call with the highest effective weight (${format(event.scheduling.effectiveWeight)}). Its medical priority stays ${statusLabel(event.priority)}.`;
  if (event.strategy === 'fcfs') return 'The oldest waiting call gets the first free ambulance in fleet order.';
  if (event.strategy === 'nearest') return 'This ambulance and call are the closest available pair.';
  return `This is the nearest free ambulance for the highest-priority waiting call (${statusLabel(event.priority)}).`;
}

function allocationMath(event) {
  return `${format(event.distanceKm)} km ÷ ${event.averageSpeed} km/h × 60 ≈ ${format(event.estimatedMinutes)} min of simulated travel.`;
}

function explainDecision(decision) {
  const { candidate, shouldReallocate } = decision;
  if (!candidate) return 'There is no eligible assignment change. Ambulances at a patient stay with that patient.';
  if (decision.protection) return `Keep the assignments. ${decision.protection} The candidate costs ${format(decision.switchCost)} and staying costs ${format(decision.stayCost)}; the safeguard takes precedence over cost.`;
  if (!shouldReallocate) {
    return `Keep the assignments. The best switch costs ${format(decision.switchCost)} including the penalty, and staying costs ${format(decision.stayCost)}.`;
  }
  const comparison = `Estimated ${decision.aging ? 'aging-weighted' : 'weighted'} delay falls by ${format(decision.improvement)} after the penalty.`;
  if (candidate.replacementResourceId) {
    return `${candidate.replacementResourceId} takes over ${candidate.targetIncidentId}, freeing ${candidate.redirectedResourceId}. ${comparison}`;
  }
  return `${candidate.redirectedResourceId} leaves its route to ${candidate.originalIncidentId} and heads to ${candidate.targetIncidentId}. The first call returns to the queue. ${comparison}`;
}

function renderDecision(state) {
  const decision = state.guided?.presentation ? state.guided.latestDecision ?? state.lastDecision : state.lastDecision;
  get('agingExplanation').hidden = !state.aging?.enabled;
  if (state.aging?.enabled) {
    const safeguardText = state.aging.safeguards === false ? 'Additional starvation safeguards and weight caps are disabled; active patient service stays protected.' : `Non-critical weights are capped at ${state.aging.nonCriticalWeightCap}.`;
    get('agingExplanation').textContent = `Older waiting calls gain ${state.aging.factor} weight per simulated minute from their original report. Medical priorities stay unchanged. ${safeguardText} Both plans use the same weights at the decision time; current weights appear in Incidents.`;
  }
  const agedDecision = Boolean(decision?.aging);
  get('costWeightHeading').textContent = agedDecision ? 'Effective weight' : 'Weight';
  for (const id of ['costBaseHeading', 'costWaitHeading', 'costFactorHeading']) get(id).hidden = !agedDecision;
  const allocations = (state.log ?? []).filter(event => event.type === 'allocation');
  const last = allocations.at(-1);
  get('allocationExplanation').textContent = last
    ? `${last.resourceId} → ${last.incidentId}. ${allocationExplanation(last)}`
    : state.simulationMode === 'automatic' ? 'Start the scenario to see dispatch decisions.' : 'Add an incident to see why an ambulance was chosen.';
  const candidate = decision?.candidate;
  get('candidateExplanation').textContent = !decision ? '' : !candidate
    ? 'Reassignment considered: no eligible ambulance change.'
    : candidate.replacementResourceId
      ? `Best candidate${decision.shouldReallocate ? ' (applied)' : ' (not applied)'}: ${candidate.replacementResourceId} takes over ${candidate.targetIncidentId}, freeing ${candidate.redirectedResourceId}.`
      : `Best candidate${decision.shouldReallocate ? ' (applied)' : ' (not applied)'}: ${candidate.redirectedResourceId} would divert from ${candidate.originalIncidentId} to ${candidate.targetIncidentId}.`;
  get('allocationMath').textContent = last ? allocationMath(last) : '';
  get('penalty').textContent = format(state.switchingPenalty);
  get('stayCost').textContent = format(decision?.stayCost);
  get('switchCost').textContent = format(decision?.switchCost);
  get('decision').textContent = decision
    ? `T+${format(decision.at)} min · ${decision.triggers.join(', ')}. ${explainDecision(decision)}`
    : state.strategy === 'dynamic' ? state.aging?.enabled ? 'Any new call or availability change can trigger an aging-based reassessment.' : 'A critical call or a change in availability can trigger a reassessment.' : 'Cost reassessment is available in the dynamic strategy.';

  const details = get('costBreakdown');
  if (state.guided?.presentation && details.dataset.demoRun !== String(state.guided.runId)) {
    details.open = false;
    get('incidentCostBreakdown').open = false;
    details.dataset.demoRun = String(state.guided.runId);
  }
  details.hidden = !decision?.forecasts?.stay.length || !state.config.priorityWeights;
  if (details.hidden) {
    details.open = false;
    details.dataset.signature = '';
    return;
  }
  const signature = JSON.stringify(decision);
  if (signature === details.dataset.signature) return;
  details.dataset.signature = signature;
  if (state.guided?.phase === 'review' && !state.guided.presentation) details.open = true;

  const { stay, switched } = decision.forecasts;
  const stayById = new Map(stay.map(entry => [entry.incidentId, entry]));
  const switchById = new Map((switched ?? []).map(entry => [entry.incidentId, entry]));
  const weights = state.config.priorityWeights;
  const outstanding = state.incidents.filter(incident =>
    stayById.has(incident.id) || switchById.has(incident.id) ||
    ['PENDING', 'ASSIGNED', 'IN_SERVICE'].includes(incident.status)
  );
  const rows = outstanding.map(incident => {
    // Keep every contribution to the saved decision even after that call arrives.
    const active = incident.status === 'IN_SERVICE' && !stayById.has(incident.id);
    const observedResponse = active ? incident.responseAt - incident.arrivalTime : undefined;
    return {
      incidentId: incident.id,
      priority: incident.priority,
      active,
      stay: stayById.get(incident.id) ?? (active ? { responseTime: observedResponse } : null),
      switched: switchById.get(incident.id) ?? (active ? { responseTime: observedResponse } : null)
    };
  });
  const weighted = (entry, weight) => entry ? format(entry.responseTime * weight) : '—';
  renderTable('costRows', rows, (row, incident) => {
    const entry = incident.stay ?? incident.switched;
    const weight = entry?.effectiveWeight ?? weights[incident.priority];
    cell(row, incident.incidentId + (incident.active ? ' · in service' : ''));
    cell(row, statusLabel(incident.priority));
    cell(row, weight);
    cell(row, incident.stay ? format(incident.stay.responseTime) : '—');
    cell(row, weighted(incident.stay, weight));
    cell(row, incident.switched ? format(incident.switched.responseTime) : '—');
    cell(row, weighted(incident.switched, weight));
    if (agedDecision) {
      cell(row, entry?.baseWeight ?? weights[incident.priority]);
      cell(row, format(entry?.waitingMinutes));
      cell(row, entry?.agingFactor ?? '—');
    }
  });
  get('costMath').textContent = switched
    ? `Stay total ${format(decision.stayCost)}. Switch subtotal ${format(decision.switchCost - decision.switchingPenalty)} + ${format(decision.switchingPenalty)} penalty = ${format(decision.switchCost)}. Totals use unrounded values.`
    : 'Only the stay plan was eligible. Displayed values are rounded.';
}

function renderLog(events) {
  const list = get('eventLog');
  const signature = JSON.stringify(events);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;

  list.replaceChildren(...events.slice().reverse().map(event => {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = `+${format(event.at)}`;
    const details = event.type === 'decision' ?
      ` · ${event.triggers.join(', ')} · stay ${format(event.stayCost)} · switch ${format(event.switchCost)} · penalty ${format(event.switchingPenalty)}` : '';
    const candidate = event.type === 'decision' && event.candidate;
    const change = candidate ?
      ` · ${candidate.replacementResourceId ?? candidate.redirectedResourceId} → ${candidate.targetIncidentId}` : '';
    item.append(time, document.createTextNode(event.message + details + change));
    if (event.type === 'allocation' || event.type === 'decision') {
      const explanation = document.createElement('p');
      explanation.className = 'muted';
      explanation.textContent = event.type === 'allocation'
        ? `${allocationExplanation(event)} ${allocationMath(event)}`
        : explainDecision(event);
      item.append(explanation);
    }
    return item;
  }));
  if (!events.length) {
    const item = document.createElement('li');
    item.textContent = 'Events appear as the simulation progresses.';
    item.className = 'muted';
    list.append(item);
  }
}

function applySettings(state) {
  for (const id of ['scenario', 'strategy', 'averageSpeed', 'switchingPenalty']) {
    if (state[id] !== null) get(id).value = state[id];
  }
  if (state.manualScenario) get('manualScenario').value = state.manualScenario;
  get('agingEnabled').checked = state.aging?.enabled ?? false;
  get('agingFactor').value = state.aging?.factor ?? 0.1;
  for (const [id, fallback] of [['nonCriticalWeightCap', 9], ['maxCriticalDelayIncrease', 2], ['maxDisplacements', 2]]) {
    get(id).value = state.aging?.[id] ?? fallback;
  }
  renderAgingSettings();
}

function renderAgingSettings() {
  const dynamic = get('strategy').value === 'dynamic';
  get('agingEnabled').disabled = !dynamic;
  if (!dynamic) get('agingEnabled').checked = false;
  const enabled = get('agingEnabled').checked;
  get('agingSettings').hidden = !enabled;
  for (const id of ['agingFactor', 'nonCriticalWeightCap', 'maxCriticalDelayIncrease', 'maxDisplacements']) get(id).disabled = !enabled;
}

function selectedAging() {
  return {
    enabled: get('agingEnabled').checked,
    factor: get('agingFactor').valueAsNumber,
    nonCriticalWeightCap: get('nonCriticalWeightCap').valueAsNumber,
    maxCriticalDelayIncrease: get('maxCriticalDelayIncrease').valueAsNumber,
    maxDisplacements: get('maxDisplacements').valueAsNumber
  };
}

function renderDashboard(state) {
  if (!configured) {
    options('scenario', state.config.scenarios);
    options('manualScenario', Object.fromEntries(
      Object.entries(state.config.manualPresets).map(([value, preset]) => [value, preset.label])
    ));
    options('strategy', state.config.strategies);
    applySettings(state);
    const { manualBounds, center } = state.config;
    setLocation(...center);
    get('latitude').min = manualBounds.minLatitude;
    get('latitude').max = manualBounds.maxLatitude;
    get('longitude').min = manualBounds.minLongitude;
    get('longitude').max = manualBounds.maxLongitude;
    updateMap = createDispatchMap(center, setLocation);
    configured = true;
  }
  const modeChanged = lastState?.simulationMode !== state.simulationMode;
  if (modeChanged) applySettings(state);
  lastState = state;
  renderMode(state);
  renderScenarioInfo(state);
  if (modeChanged && state.simulationMode === 'automatic' && !experiments && !loadingExperiments) {
    initializeExperiments();
  }
  get('playback').value = String(state.speed);
  renderSummary(state);
  renderAmbulanceTable(state);
  renderIncidentTable(state);
  renderDecision(state);
  renderLog(state.log);
  updateMap?.(state);
}

async function request(path, init) {
  const response = await fetch(path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Request failed.');
  return data;
}

async function poll() {
  if (sending || pollInFlight) return;
  pollInFlight = true;
  const started = version;
  try {
    const state = await request('/api/state');
    if (started !== version) return;
    renderDashboard(state);
    if (get('notice').dataset.source === 'poll') get('notice').textContent = '';
  } catch {
    if (started === version) {
      get('notice').dataset.source = 'poll';
      get('notice').textContent = 'Could not reach the simulation backend. Retrying…';
    }
  } finally {
    pollInFlight = false;
  }
}

async function send(command) {
  if (sending) return;
  sending = true;
  if (lastState) renderMode(lastState);
  version++;
  try {
    const state = await request('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command)
    });
    renderDashboard(state);
    if (command.action === 'incident') updateMap?.clearSelection();
    if (['reset', 'guided', 'starvation-demo', 'starvation-start', 'starvation-replay', 'starvation-restart', 'starvation-exit'].includes(command.action)) applySettings(state);
    if (command.action === 'starvation-exit') get('starvationVariant').value = 'original';
    get('notice').textContent = '';
  } catch (error) {
    get('notice').dataset.source = 'command';
    get('notice').textContent = error.message;
    if (lastState) get('playback').value = String(lastState.speed);
    if (command.action === 'reset' && lastState) applySettings(lastState);
  } finally {
    sending = false;
    if (lastState) renderMode(lastState);
  }
}

function renderExperiments() {
  if (!experiments) return;
  const { summary, strategies, metrics } = experiments;
  const rows = summary.filter(row => row.scenario === get('experimentScenario').value);
  const metric = get('chartMetric').value;
  const max = Math.max(0, ...rows.map(row => row[metric] ?? 0));
  const headings = get('experimentHead');
  headings.replaceChildren();
  const header = headings.insertRow();
  for (const title of ['Strategy', ...Object.values(metrics), 'Not reached', 'Reached / total', 'Critical reached / total']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    header.append(th);
  }
  renderTable('experimentRows', rows, (row, result) => {
    cell(row, strategies[result.strategy]);
    for (const key of Object.keys(metrics)) cell(row, format(result[key]));
    cell(row, format(result.meanNotReached));
    cell(row, `${result.totalResponded} / ${result.totalIncidents}`);
    cell(row, `${result.totalCriticalResponded} / ${result.totalCritical}`);
  });

  get('experimentChart').replaceChildren(...rows.map(row => {
    const item = document.createElement('div');
    item.setAttribute('role', 'listitem');
    item.className = `chart-row ${row.strategy}`;
    const label = document.createElement('span');
    label.textContent = strategies[row.strategy];
    const track = document.createElement('div');
    track.className = 'chart-track';
    track.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('div');
    bar.style.width = `${max && row[metric] !== null ? row[metric] * 100 / max : 0}%`;
    track.append(bar);
    const value = document.createElement('strong');
    value.textContent = format(row[metric]);
    item.append(label, track, value);
    return item;
  }));
}

async function initializeExperiments() {
  loadingExperiments = true;
  get('experimentSet').disabled = true;
  try {
    const aging = get('experimentSet').value === 'aging';
    const endpoint = aging ? '/api/aging-experiments' : '/api/experiments';
    experiments = await request(endpoint);
    get('summaryExport').href = endpoint + '/summary.csv';
    get('runsExport').href = endpoint + '/runs.csv';
    get('agingExperimentNote').hidden = !aging;
    get('experimentInfo').textContent =
      `${experiments.runs} matched seeds per scenario · ${experiments.summary[0].horizonMinutes}-minute cutoff · mean across runs`;
    options('experimentScenario', experiments.scenarios);
    options('chartMetric', experiments.metrics);
    get('chartMetric').value = 'weightedDelay';
    renderExperiments();
  } catch {
    get('experimentSet').value = experiments?.aging ? 'aging' : 'original';
    get('experimentInfo').textContent = 'Experiment results could not be loaded. Switch modes or refresh to retry.';
  } finally {
    loadingExperiments = false;
    get('experimentSet').disabled = false;
  }
}

for (const [id, action] of [
  ['runSimulationBtn', 'start'], ['pauseSimulationBtn', 'pause'], ['resumeSimulationBtn', 'resume']
]) {
  get(id).addEventListener('click', () => send({ action }));
}
for (const kind of ['manual', 'automatic']) {
  get(kind + 'Mode').addEventListener('click', () => {
    if (lastState?.simulationMode !== kind) send({ action: 'reset', simulationMode: kind });
  });
}
get('guidedDemoBtn').addEventListener('click', () => send({ action: 'guided' }));
get('starvationBaselineBtn').addEventListener('click', () => send({ action: 'starvation-start',
  example: get('starvationExample').value, variant: get('starvationVariant').value }));
get('starvationNextBtn').addEventListener('click', () => send({ action: 'starvation-next' }));
get('starvationNextInlineBtn').addEventListener('click', () => send({ action: 'starvation-next' }));
get('starvationPlayBtn').addEventListener('click', () => send({ action: 'starvation-play' }));
get('starvationPlayInlineBtn').addEventListener('click', () => send({ action: 'starvation-play' }));
get('starvationOriginalBtn').addEventListener('click', () => send({ action: 'starvation-replay', variant: 'original' }));
get('starvationAgingOnlyBtn').addEventListener('click', () => send({ action: 'starvation-replay', variant: 'aging_only' }));
get('starvationAgingBtn').addEventListener('click', () => send({ action: 'starvation-replay', variant: 'full' }));
get('starvationRestartBtn').addEventListener('click', () => send({ action: 'starvation-restart' }));
get('starvationExitBtn').addEventListener('click', () => send({ action: 'starvation-exit' }));
get('agingEnabled').addEventListener('change', renderAgingSettings);
get('strategy').addEventListener('change', renderAgingSettings);
get('experimentSet').addEventListener('change', initializeExperiments);
get('settingsForm').addEventListener('submit', event => {
  event.preventDefault();
  send({
    action: 'reset', simulationMode: lastState?.simulationMode,
    scenario: lastState?.simulationMode === 'automatic' ? get('scenario').value : undefined,
    manualScenario: lastState?.simulationMode === 'manual' ? get('manualScenario').value : undefined,
    strategy: get('strategy').value,
    averageSpeed: get('averageSpeed').valueAsNumber, switchingPenalty: get('switchingPenalty').valueAsNumber,
    aging: selectedAging()
  });
});
get('playback').addEventListener('change', event => send({ action: 'speed', speed: Number(event.target.value) }));
get('incidentForm').addEventListener('submit', event => {
  event.preventDefault();
  send({
    action: 'incident', priority: get('priority').value, serviceDuration: get('serviceDuration').valueAsNumber,
    latitude: get('latitude').valueAsNumber, longitude: get('longitude').valueAsNumber
  });
});
for (const id of ['latitude', 'longitude']) {
  get(id).addEventListener('change', () => {
    const latitude = get('latitude').valueAsNumber;
    const longitude = get('longitude').valueAsNumber;
    if (Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
        Number.isFinite(longitude) && longitude >= -180 && longitude <= 180) {
      updateMap?.selectLocation(latitude, longitude);
    }
  });
}
get('experimentScenario').addEventListener('change', renderExperiments);
get('manualScenario').addEventListener('change', event => {
  if (lastState?.simulationMode !== 'manual') return;
  send({
    action: 'reset', simulationMode: 'manual', manualScenario: event.target.value,
    strategy: get('strategy').value,
    averageSpeed: get('averageSpeed').valueAsNumber,
    switchingPenalty: get('switchingPenalty').valueAsNumber,
    aging: selectedAging()
  });
});
get('scenario').addEventListener('change', () => {
  if (lastState?.simulationMode === 'automatic') renderScenarioInfo(lastState);
});
get('chartMetric').addEventListener('change', renderExperiments);
async function pollLoop() {
  await poll();
  setTimeout(pollLoop, lastState?.guided?.phase === 'playing' ? 80 : 350);
}
pollLoop();

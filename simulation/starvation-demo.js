const { Simulation } = require('./simulation');
const { createStarvationScenario } = require('./scenarios');
const { schedulingWeight } = require('./aging');
const { getPriorityWeight } = require('./reallocation');

const DEMO_VARIANTS = {
  original: 'Original Algorithm — Without Aging',
  aging_only: 'Aging Only — Without Additional Starvation Safeguards',
  full: 'Aging + Safeguards — Complete Dynamic V2'
};
const DEMO_EXAMPLES = {
  weight: '1. Aging changes the cost decision',
  safeguard: '2. A safeguard overrides a cheaper switch'
};

function createDemoInput(example = 'weight') {
  if (!Object.hasOwn(DEMO_EXAMPLES, example)) throw new RangeError('Unknown starvation example.');
  const input = createStarvationScenario();
  input.events = input.events.slice(0, 4);
  // Fixed geographic input, selected experimentally. No outcome is scripted.
  if (example === 'weight') input.events[3].incident.longitude = 91.682;
  return {
    resources: input.resources.map(r => ({ ...r })), events: input.events,
    horizon: 90, averageSpeed: 35, switchingPenalty: 5,
    originalIncidentId: 'STARVE-OLD', keyAt: 5
  };
}

function demoAging(variant) {
  if (!Object.hasOwn(DEMO_VARIANTS, variant)) throw new RangeError('Unknown starvation configuration.');
  return { enabled: variant !== 'original', safeguards: variant === 'full', factor: 0.1 };
}

function explainDemoDecision(decision, originalId) {
  if (!decision?.candidate) return { action: 'Continue', mechanism: 'none', reason: 'No voluntary assignment change is being compared.' };
  const fixedTotal = rows => rows.reduce((sum, row) => sum + getPriorityWeight(row.priority) * row.responseTime, 0);
  const fixedStayCost = fixedTotal(decision.forecasts.stay);
  const fixedSwitchCost = fixedTotal(decision.forecasts.switched) + decision.switchingPenalty;
  const facts = { fixedStayCost, fixedSwitchCost };
  if (decision.shouldReallocate) {
    return { ...facts, action: 'Divert', mechanism: 'cost', reason:
      decision.candidate.originalIncidentId === originalId && !decision.candidate.replacementResourceId
        ? 'The switch costs less, including the switching penalty. The original incident has lost its ambulance and returned to the pending queue.'
        : 'The switch costs less, including the switching penalty; the engine changes the assignment.' };
  }
  if (decision.switchCost < decision.stayCost && decision.protection) {
    return { ...facts, action: 'Retain', mechanism: 'safeguard', reason:
      `${decision.protection} This safeguard blocks the diversion despite a lower switching cost.` };
  }
  if (decision.aging?.enabled && fixedSwitchCost < fixedStayCost && decision.switchCost >= decision.stayCost) {
    return { ...facts, action: 'Retain', mechanism: 'aging', reason:
      'The increased effective weight makes retaining the original assignment less costly. Using fixed medical weights on these same response forecasts would favor switching.' +
      (decision.protection ? ` A safeguard also applies: ${decision.protection}` : ' No additional starvation safeguard is active.') };
  }
  return { ...facts, action: 'Retain', mechanism: 'cost', reason:
    'Switching does not lower the total cost including the penalty.' + (decision.protection ? ` ${decision.protection}` : '') };
}

function compareDemo(example) {
  const input = createDemoInput(example);
  return Object.keys(DEMO_VARIANTS).map(variant => {
    const sim = new Simulation({ ...input, aging: demoAging(variant) });
    sim.advanceTo(input.keyAt);
    const keyDecision = sim.lastDecision;
    const original = sim.incidentById(input.originalIncidentId);
    const keyWeight = schedulingWeight(original, sim.clock, sim.aging).effectiveWeight;
    const keyOutcome = original.assignedResourceId ? `${original.status} → ${original.assignedResourceId}` : original.status;
    sim.advanceTo(input.horizon);
    return {
      variant, label: DEMO_VARIANTS[variant], keyAt: input.keyAt,
      originalDiversions: original.displacementCount,
      totalDiversions: sim.incidents.reduce((sum, i) => sum + i.displacementCount, 0),
      waitingMinutes: (original.responseAt ?? sim.clock) - original.arrivalTime,
      observedResponseMinutes: original.responseAt === null ? null : original.responseAt - original.arrivalTime,
      keyWeight, stayCost: keyDecision.stayCost, switchCost: keyDecision.switchCost,
      keyOutcome, finalOutcome: original.status,
      ...explainDemoDecision(keyDecision, input.originalIncidentId)
    };
  });
}

// Only key-decision facts are shown during the demo; future observed responses
// remain in the final comparison. Every value is obtained from a matched replay.
function compareKeyDecisions(example) {
  return Object.keys(DEMO_VARIANTS).map(variant => {
    const input = createDemoInput(example);
    const sim = new Simulation({ ...input, aging: demoAging(variant) });
    sim.advanceTo(input.keyAt);
    return { variant, label: DEMO_VARIANTS[variant], at: input.keyAt,
      weight: schedulingWeight(sim.incidentById(input.originalIncidentId), sim.clock, sim.aging).effectiveWeight,
      stayCost: sim.lastDecision.stayCost, switchCost: sim.lastDecision.switchCost,
      ...explainDemoDecision(sim.lastDecision, input.originalIncidentId) };
  });
}

class StarvationDemo {
  constructor(example = 'weight', variant = 'original') {
    this.input = createDemoInput(example);
    this.example = example;
    this.variant = variant;
    this.simulation = new Simulation({ ...this.input, aging: demoAging(variant) });
    this.stepNumber = 0;
    this.latestDecision = null;
    this.keyDecision = null;
    this.comparison = null;
    this.events = this.simulation.log.slice();
    this.playback = null;
    this.reassessment = null;
    this.decisionWeight = null;
    this.newIncidentIds = [];
    this.keyComparison = compareKeyDecisions(example);
  }

  nextEventAt() {
    if (this.comparison) throw new RangeError('This demonstration is complete. Replay or restart it.');
    const sim = this.simulation;
    return Math.min(sim.nextTransition(), sim.events[sim.eventIndex]?.at ?? Infinity, this.input.horizon);
  }

  play() {
    if (this.playback) throw new RangeError('Already playing to the next event.');
    const target = this.nextEventAt();
    const sim = this.simulation;
    // Render a preview through the SAME engine. Commit the authoritative engine
    // once at the event boundary, exactly as immediate stepping does. This also
    // avoids poll-frequency rounding differences in accumulated busy minutes.
    const preview = Object.assign(Object.create(Simulation.prototype), structuredClone(sim));
    const moving = sim.resources.some(r => r.status === 'EN_ROUTE');
    this.playback = { preview, target, from: sim.clock, elapsed: 0,
      seconds: Math.min(moving ? 6 : 1.5, Math.max(0.3, (target - sim.clock) * 4)) };
  }

  advancePlayback(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Invalid playback elapsed time.');
    if (!this.playback) return;
    const p = this.playback;
    p.elapsed = Math.min(p.seconds, p.elapsed + seconds);
    if (p.elapsed >= p.seconds) {
      this.next();
    } else {
      const at = p.from + (p.target - p.from) * p.elapsed / p.seconds;
      // Rounding may land on the target for a nearly instantaneous trip.
      if (at < p.target) p.preview.advanceTo(at);
    }
  }

  viewSimulation() {
    return this.playback?.preview ?? this.simulation;
  }

  next() {
    const next = this.nextEventAt();
    this.playback = null;
    const sim = this.simulation;
    const start = sim.log.length;
    sim.advanceTo(next);
    this.events = sim.log.slice(start);
    for (const event of this.events) {
      if (event.type === 'decision' && event.candidate) {
        this.latestDecision = event;
        const candidate = event.candidate;
        const resource = sim.resources.find(r => r.id === candidate.redirectedResourceId);
        this.reassessment = { at: event.at, resourceId: resource.id,
          beforeId: candidate.originalIncidentId,
          afterId: resource.assignedIncidentId,
          position: { latitude: resource.latitude, longitude: resource.longitude } };
        this.reassessment.changed = this.reassessment.beforeId !== this.reassessment.afterId;
        this.decisionWeight = schedulingWeight(sim.incidentById(this.input.originalIncidentId), sim.clock, sim.aging);
      }
    }
    if (this.events.some(e => e.type === 'incident')) {
      this.newIncidentIds = sim.incidents.filter(i => i.arrivalTime === sim.clock && i.id !== this.input.originalIncidentId).map(i => i.id);
    }
    if (sim.clock === this.input.keyAt) this.keyDecision = this.latestDecision;
    this.stepNumber++;
    if (sim.clock === this.input.horizon) this.comparison = compareDemo(this.example);
  }

  snapshot() {
    const sim = this.viewSimulation();
    const original = sim.incidentById(this.input.originalIncidentId);
    const decision = this.latestDecision;
    const explanation = explainDemoDecision(decision, original.id);
    const events = this.events.filter(e => ['incident', 'arrival', 'completion', 'allocation'].includes(e.type));
    const upcoming = sim.events[sim.eventIndex];
    let stage;
    if (this.variant === 'full' && this.example === 'safeguard') {
      stage = { number: 6, title: 'Additional safeguards', description: 'Replay the same calls. Compare the cost decision with the operational protection.' };
    } else if (this.variant !== 'original') {
      stage = { number: 5, title: 'Replay with aging', description: 'The calls are identical. Watch the original incident gain weight as it waits.' };
    } else if (original.displacementCount >= 2) {
      stage = { number: 4, title: 'Starvation risk', description: `The original incident has lost its ambulance ${original.displacementCount} times. Each cheaper diversion can prolong its wait.` };
    } else if (this.playback && upcoming?.at === this.playback.target) {
      stage = { number: 2, title: 'New critical incident', description: `Watch the ambulance move. A new critical call will appear at minute ${upcoming.at}.` };
    } else if (this.stepNumber === 0) {
      stage = { number: 1, title: 'Initial allocation', description: 'The ambulance is heading to the original incident. Play to Next Event to follow its movement.' };
    } else {
      stage = { number: 3, title: 'Decision', description: 'The simulation pauses at the outcome. Compare the destinations and costs below.' };
    }
    const routeChange = this.reassessment?.changed
      ? `${this.reassessment.resourceId} changed direction: ${this.reassessment.beforeId} → ${this.reassessment.afterId ?? 'unassigned'}.`
      : this.reassessment ? `${this.reassessment.resourceId} keeps its destination: ${this.reassessment.afterId}.` : '';
    return {
      kind: 'starvation', presentation: true, phase: this.playback ? 'playing' : this.comparison ? 'complete' : 'review',
      example: this.example, exampleLabel: DEMO_EXAMPLES[this.example],
      variant: this.variant, variantLabel: DEMO_VARIANTS[this.variant],
      originalIncidentId: original.id, stepNumber: this.stepNumber,
      input: this.input, latestDecision: decision, keyDecision: this.keyDecision,
      stage, reassessment: this.reassessment, newIncidentIds: this.newIncidentIds, routeChange,
      keyComparison: this.keyComparison,
      playback: this.playback ? { target: this.playback.target, progress: this.playback.elapsed / this.playback.seconds } : null,
      keyAt: this.input.keyAt, atKeyDecision: sim.clock === this.input.keyAt,
      eventText: this.comparison ? 'Observation cutoff reached. Compare all three matched engine replays below.'
        : events.map(e => e.message).join(' · '),
      focus: {
        destination: sim.resources.map(r => `${r.id} → ${r.assignedIncidentId ?? 'unassigned'} (${r.status})`).join(' · '),
        status: original.status, originalDiversions: original.displacementCount,
        ...schedulingWeight(original, sim.clock, sim.aging),
        calculation: this.decisionWeight ?? schedulingWeight(original, sim.clock, sim.aging),
        observedResponseMinutes: original.responseAt === null ? null : original.responseAt - original.arrivalTime,
        decisionAt: decision?.at ?? null, stayCost: decision?.stayCost ?? null, switchCost: decision?.switchCost ?? null,
        ...explanation
      },
      comparison: this.comparison
    };
  }
}

module.exports = { DEMO_VARIANTS, DEMO_EXAMPLES, createDemoInput, demoAging, explainDemoDecision, compareDemo, compareKeyDecisions, StarvationDemo };

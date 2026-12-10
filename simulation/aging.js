const { PRIORITY_WEIGHTS, getPriorityWeight } = require('./reallocation');

const DEFAULT_AGING = Object.freeze({
  enabled: false,
  safeguards: true,
  factor: 0.1,
  nonCriticalWeightCap: 9,
  maxCriticalDelayIncrease: 2,
  maxDisplacements: 2
});

function agingOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('Invalid aging settings.');
  }
  const config = { ...DEFAULT_AGING, ...options };
  if (typeof config.enabled !== 'boolean' || typeof config.safeguards !== 'boolean' ||
      !Number.isFinite(config.factor) || config.factor < 0 || config.factor > 10 ||
      !Number.isFinite(config.nonCriticalWeightCap) || config.nonCriticalWeightCap < 5 || config.nonCriticalWeightCap > 10 ||
      !Number.isFinite(config.maxCriticalDelayIncrease) || config.maxCriticalDelayIncrease < 0 || config.maxCriticalDelayIncrease > 120 ||
      !Number.isInteger(config.maxDisplacements) || config.maxDisplacements < 0 || config.maxDisplacements > 100) {
    throw new RangeError('Invalid aging settings: factor 0–10, non-critical cap 5–10, critical delay allowance 0–120 min, diversion limit 0–100.');
  }
  return Object.freeze(config);
}

function schedulingWeight(incident, now, config = DEFAULT_AGING, priorityWeights = PRIORITY_WEIGHTS) {
  const baseWeight = getPriorityWeight(incident.priority, priorityWeights);
  // Waiting ends at first patient contact, not at assignment or reassignment.
  const waitingMinutes = Math.max(0, (incident.responseAt ?? now) - incident.arrivalTime);
  const rawWeight = baseWeight + (config.enabled ? config.factor * waitingMinutes : 0);
  const effectiveWeight = config.enabled && config.safeguards !== false && incident.priority !== 'CRITICAL'
    ? Math.min(rawWeight, config.nonCriticalWeightCap) : rawWeight;
  return { baseWeight, waitingMinutes, agingFactor: config.enabled ? config.factor : 0,
    rawWeight, effectiveWeight, capped: effectiveWeight < rawWeight };
}

function compareAgedIncidents(a, b, weights, priorityWeights = PRIORITY_WEIGHTS) {
  return weights.get(b.id).effectiveWeight - weights.get(a.id).effectiveWeight ||
    getPriorityWeight(b.priority, priorityWeights) - getPriorityWeight(a.priority, priorityWeights) ||
    a.arrivalTime - b.arrivalTime;
}

// These are per-decision safeguards, not a waiting-time guarantee.
function reallocationProtection(simulation, change, stay, switched) {
  if (!simulation.aging.enabled || simulation.aging.safeguards === false) return null;
  const original = simulation.incidentById(change.redirected.assignedIncidentId);
  if (!change.replacement) {
    if (original.displacementCount >= simulation.aging.maxDisplacements) {
      return `${original.id} has reached the limit of ${simulation.aging.maxDisplacements} voluntary diversions; keep its ambulance on the way.`;
    }
    if (original.priority === 'CRITICAL' && change.target.priority !== 'CRITICAL') {
      return `Keep the ambulance heading to critical incident ${original.id}; a lower medical priority cannot divert it.`;
    }
  }
  const baseline = new Map(stay.map(row => [row.incidentId, row.responseTime]));
  for (const row of switched) {
    if (row.priority === 'CRITICAL' &&
        row.responseTime - baseline.get(row.incidentId) > simulation.aging.maxCriticalDelayIncrease + 1e-9) {
      return `Protect critical incident ${row.incidentId}: this switch adds more than ${simulation.aging.maxCriticalDelayIncrease} minutes to its forecast response.`;
    }
  }
  return null;
}

module.exports = { DEFAULT_AGING, agingOptions, schedulingWeight, compareAgedIncidents, reallocationProtection };

const { getPriorityValue } = require('./allocation');
const { evaluateReallocation } = require('./reallocation');
const { travelMinutes, predictRelease, estimateResponseMinutes } = require('./response-time');
const { schedulingWeight, compareAgedIncidents, reallocationProtection } = require('./aging');

function byArrival(a, b) {
  return a.arrivalTime - b.arrivalTime;
}

function byPriority(a, b) {
  return getPriorityValue(b.priority) - getPriorityValue(a.priority) || byArrival(a, b);
}

function forecast(simulation, change, weights) {
  const { clock, resources, incidents, averageSpeed, forecastMinutes } = simulation;
  const responses = [];

  function record(incident, remainingMinutes) {
    responses.push({
      incidentId: incident.id,
      priority: incident.priority,
      ...(weights ? weights.get(incident.id) : {}),
      responseTime: clock - incident.arrivalTime + Math.min(remainingMinutes, forecastMinutes)
    });
  }

  let displaced = null;
  const releases = resources.map(resource => {
    const current = simulation.incidentById(resource.assignedIncidentId);
    if (resource === change?.redirected) {
      if (change.replacement) return { at: clock, position: resource };
      displaced = current;
    }
    const target = resource === change?.redirected ? change.target
      : resource === change?.replacement ? change.target
      : resource.status === 'EN_ROUTE' ? current
      : null;

    if (target) {
      const arrival = resource === change?.redirected || resource === change?.replacement
        ? clock + travelMinutes(resource, target, averageSpeed)
        : resource.trip.arrivesAt;
      record(target, arrival - clock);
      return { at: arrival + target.serviceDuration, position: target };
    }
    return predictRelease(resource, current, clock);
  });

  const queue = incidents.filter(incident =>
    (incident.status === 'PENDING' || incident === displaced) && incident !== change?.target
  ).sort(weights ? (a, b) => compareAgedIncidents(a, b, weights, simulation.priorityWeights) : byPriority);
  for (const incident of queue) {
    // The priority dispatcher works at each release time and chooses the closest
    // unit among those free at that time.
    let selected = null;
    let response = Infinity;
    for (const release of releases) {
      if (release.at >= clock + forecastMinutes) continue;
      const estimate = estimateResponseMinutes(release, incident, clock, averageSpeed);
      if (!selected || release.at < selected.at ||
          (release.at === selected.at && estimate < response)) {
        selected = release;
        response = estimate;
      }
    }
    record(incident, response);
    if (selected) {
      selected.at = clock + response + incident.serviceDuration;
      selected.position = incident;
    }
  }
  return responses;
}

function planReallocation(simulation) {
  const { incidents, resources, switchingPenalty, priorityWeights } = simulation;
  // Freeze one weight per incident at decision time for BOTH counterfactual plans.
  const weights = simulation.aging.enabled
    ? new Map(incidents.map(i => [i.id, schedulingWeight(i, simulation.clock, simulation.aging, priorityWeights)])) : null;
  const stay = forecast(simulation, undefined, weights);
  const pending = incidents.filter(incident => incident.status === 'PENDING')
    .sort(weights ? (a, b) => compareAgedIncidents(a, b, weights, priorityWeights) : byPriority);
  const enRoute = resources.filter(resource => resource.status === 'EN_ROUTE');
  let best = null;
  let blocked = null;

  function consider(change) {
    const switched = forecast(simulation, change, weights);
    const result = evaluateReallocation(stay, switched, switchingPenalty, priorityWeights);
    const protection = reallocationProtection(simulation, change, stay, switched);
    if (protection) {
      if (!blocked || result.switchCost < blocked.switchCost) {
        blocked = { ...result, shouldReallocate: false, protection, change, forecasts: { stay, switched } };
      }
      return;
    }
    if (!best || result.switchCost < best.switchCost) {
      best = { ...result, change, forecasts: { stay, switched } };
    }
  }

  for (const redirected of enRoute) {
    for (const target of pending) consider({ redirected, target });
    for (const replacement of resources.filter(resource => resource.status === 'AVAILABLE')) {
      consider({ redirected, replacement, target: simulation.incidentById(redirected.assignedIncidentId) });
    }
  }
  return best ?? blocked ?? {
    ...evaluateReallocation(stay, stay, switchingPenalty, priorityWeights),
    forecasts: { stay, switched: null },
    switchCost: null,
    improvement: null,
    change: null
  };
}

module.exports = { byArrival, planReallocation };

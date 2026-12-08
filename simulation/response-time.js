const { calculateDistance } = require('./allocation');

function travelMinutes(from, to, speedKmh) {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new RangeError('Average ambulance speed must be positive.');
  }
  return calculateDistance(from, to) * 60 / speedKmh;
}

// Earliest time and position this unit could start another assignment.
function predictRelease(resource, incident, now) {
  if (resource.status === 'AVAILABLE') return { at: now, position: resource };
  if (resource.status === 'EN_ROUTE') {
    return { at: resource.trip.arrivesAt + incident.serviceDuration, position: incident };
  }
  if (resource.status === 'SERVICING') {
    return { at: resource.serviceEndsAt, position: resource };
  }
  const recoveryAt = resource.recoveryAt ?? Infinity;
  return { at: recoveryAt + (resource.remainingService ?? 0), position: resource };
}

function estimateResponseMinutes(release, incident, now, speedKmh) {
  return Math.max(0, release.at - now) + travelMinutes(release.position, incident, speedKmh);
}

module.exports = { travelMinutes, predictRelease, estimateResponseMinutes };

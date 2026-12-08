function calculateDistance(resource, incident) {
  const earthRadiusKm = 6371;

  const latitude1 = resource.latitude * Math.PI / 180;
  const latitude2 = incident.latitude * Math.PI / 180;

  const latitudeDifference =
    (incident.latitude - resource.latitude) * Math.PI / 180;

  const longitudeDifference =
    (incident.longitude - resource.longitude) * Math.PI / 180;

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(latitude1) *
    Math.cos(latitude2) *
    Math.sin(longitudeDifference / 2) ** 2;

  const clamped = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));

  return earthRadiusKm * c;
}

function findClosestAvailableResource(incident, resources) {
  const availableResources = resources.filter(
    (resource) => resource.status === 'AVAILABLE'
  );

  if (availableResources.length === 0) {
    return null;
  }

  let closestResource = availableResources[0];
  let closestDistance = calculateDistance(
    closestResource,
    incident
  );

  for (let i = 1; i < availableResources.length; i++) {
    const resource = availableResources[i];

    const distance = calculateDistance(resource, incident);

    if (distance < closestDistance) {
      closestResource = resource;
      closestDistance = distance;
    }
  }

  return closestResource;
}
function getPriorityValue(priority) {
  const priorityValues = {
    CRITICAL: 4,
    HIGH: 3,
    MEDIUM: 2,
    LOW: 1
  };

  return priorityValues[priority] || 0;
}
function getHighestPriorityIncident(incidents) {
  const pendingIncidents = incidents.filter(
    (incident) => incident.status === 'PENDING' || incident.status === 'UNASSIGNED'
  );

  if (pendingIncidents.length === 0) {
    return null;
  }

  let highestPriorityIncident = pendingIncidents[0];

  for (let i = 1; i < pendingIncidents.length; i++) {
    const incident = pendingIncidents[i];

    if (
      getPriorityValue(incident.priority) >
      getPriorityValue(highestPriorityIncident.priority)
    ) {
      highestPriorityIncident = incident;
    }
  }

  return highestPriorityIncident;
}
function assignResource(incident, resource) {
  // Reject invalid ownership before mutating either side. Transfers must detach
  // the old owner first; assignment must never silently overwrite an active link.
  if (!['PENDING', 'UNASSIGNED'].includes(incident.status) || incident.assignedResourceId != null) {
    throw new RangeError(`Incident ${incident.id} is already assigned or is not pending.`);
  }
  if (resource.status !== 'AVAILABLE' || resource.assignedIncidentId != null || resource.trip != null) {
    throw new RangeError(`Ambulance ${resource.id} must be available and unassigned.`);
  }
  resource.status = 'BUSY';
  resource.assignedIncidentId = incident.id;
  incident.status = 'ASSIGNED';
  incident.assignedResourceId = resource.id;

  return { incident, resource, distance: calculateDistance(resource, incident) };
}

function allocateResource(incidents, resources) {
  const incident = getHighestPriorityIncident(incidents);

  if (!incident) {
    return null;
  }

  const resource = findClosestAvailableResource(
    incident,
    resources
  );

  if (!resource) {
    return null;
  }

  return assignResource(incident, resource);
}

module.exports = {
  calculateDistance,
  findClosestAvailableResource,
  getPriorityValue,
  getHighestPriorityIncident,
  allocateResource,
  assignResource
};

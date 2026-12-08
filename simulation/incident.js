class Incident {
  constructor({
    id,
    priority,
    latitude,
    longitude,
    arrivalTime = 0,
    serviceDuration = 8,
    status = 'UNASSIGNED'
  }) {
    this.id = id;
    this.priority = priority;
    this.latitude = latitude;
    this.longitude = longitude;
    this.arrivalTime = arrivalTime;
    this.status = status;
    this.serviceDuration = serviceDuration;
    this.assignedResourceId = null;
    this.responseAt = null;
    this.completionTime = null;
    this.displacementCount = 0;
  }
}

module.exports = { Incident };

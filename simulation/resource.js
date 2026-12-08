class Resource {
  constructor({
    id,
    latitude,
    longitude,
    status = 'AVAILABLE',
    assignedIncidentId = null
  }) {
    this.id = id;
    this.latitude = latitude;
    this.longitude = longitude;
    this.status = status;
    this.assignedIncidentId = assignedIncidentId;
    this.trip = null;
    this.serviceEndsAt = null;
    this.remainingService = null;
    this.recoveryAt = null;
    this.busyMinutes = 0;
  }
}

module.exports = { Resource };

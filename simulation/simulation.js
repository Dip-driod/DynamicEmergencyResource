const { Incident } = require('./incident');
const { Resource } = require('./resource');
const {
  allocateResource, assignResource, calculateDistance, findClosestAvailableResource
} = require('./allocation');
const { travelMinutes } = require('./response-time');
const { PRIORITY_WEIGHTS, DEFAULT_SWITCHING_PENALTY, priorityWeightsOptions } = require('./reallocation');
const { byArrival, planReallocation } = require('./dispatch-plan');
const { agingOptions, schedulingWeight, compareAgedIncidents } = require('./aging');

const STRATEGIES = {
  fcfs: 'First Come First Serve',
  nearest: 'Nearest Resource First',
  priority: 'Priority-Based Nearest',
  dynamic: 'Dynamic Cost-Based Reallocation'
};
const DEFAULT_AVERAGE_SPEED = 35;

class Simulation {
  constructor({
    resources, events = [], strategy = 'dynamic', averageSpeed = DEFAULT_AVERAGE_SPEED,
    switchingPenalty = DEFAULT_SWITCHING_PENALTY, forecastMinutes = 120, logEvents = true, aging = {},
    priorityWeights = PRIORITY_WEIGHTS
  }) {
    if (!Object.hasOwn(STRATEGIES, strategy)) throw new RangeError('Unknown strategy.');
    if (new Set(resources.map(resource => resource.id)).size !== resources.length) {
      throw new RangeError('Unique ambulance IDs are required.');
    }
    if (!Number.isFinite(averageSpeed) || averageSpeed <= 0 ||
        !Number.isFinite(switchingPenalty) || switchingPenalty < 0 ||
        !Number.isFinite(forecastMinutes) || forecastMinutes <= 0) {
      throw new RangeError('Invalid simulation parameters.');
    }
    this.resources = resources.map(resource => new Resource(resource));
    this.incidents = [];
    this.events = events.slice().sort((a, b) => a.at - b.at);
    this.eventIndex = 0;
    this.clock = 0;
    this.strategy = strategy;
    this.aging = agingOptions(aging);
    this.priorityWeights = priorityWeightsOptions(priorityWeights);
    if (this.aging.enabled && strategy !== 'dynamic') {
      throw new RangeError('Starvation mitigation requires the dynamic strategy.');
    }
    this.averageSpeed = averageSpeed;
    this.switchingPenalty = switchingPenalty;
    this.forecastMinutes = forecastMinutes;
    this.logEvents = logEvents;
    this.log = [];
    this.reallocations = 0;
    this.breakdownDisplacements = 0;
    this.lastDecision = null;
    this.advanceTo(0);
  }

  record(type, message, details = {}) {
    if (this.logEvents) this.log.push({ at: this.clock, type, message, ...details });
  }

  incidentById(id) {
    return this.incidents.find(incident => incident.id === id);
  }

  registerIncident(details) {
    if (this.incidentById(details.id)) throw new RangeError('Unique incident IDs are required.');
    const incident = new Incident({ ...details, arrivalTime: this.clock, status: 'PENDING' });
    this.incidents.push(incident);
    this.record('incident', `${incident.id} reported · ${incident.priority}`);
    return incident;
  }

  addIncident(details) {
    const incident = this.registerIncident(details);
    this.dispatch(incident.priority === 'CRITICAL' ? ['critical incident'] : this.aging.enabled ? ['incident reported'] : []);
    this.finishImmediateTransitions();
    if (incident.status === 'PENDING') {
      this.record('waiting', `${incident.id} is pending. All ambulances are busy or unavailable, and no diversion was approved for this call.`);
    }
  }

  startTrip(incident, resource, allocation = assignResource(incident, resource), reassigned = false) {
    if (resource.status !== 'BUSY' || resource.assignedIncidentId !== incident.id ||
        incident.status !== 'ASSIGNED' || incident.assignedResourceId !== resource.id) {
      throw new RangeError('A trip requires a newly assigned, reciprocal ambulance–incident pair.');
    }
    const eta = travelMinutes(resource, incident, this.averageSpeed);
    resource.status = 'EN_ROUTE';
    resource.trip = {
      origin: { latitude: resource.latitude, longitude: resource.longitude },
      startedAt: this.clock,
      arrivesAt: this.clock + eta
    };
    this.record('allocation', `${resource.id} dispatched to ${incident.id} · ETA ${eta.toFixed(2)} min`, {
      incidentId: incident.id, resourceId: resource.id, priority: incident.priority,
      estimatedMinutes: eta, distanceKm: allocation.distance, averageSpeed: this.averageSpeed,
      strategy: this.strategy, reassigned,
      ...(this.aging.enabled ? { scheduling: schedulingWeight(incident, this.clock, this.aging, this.priorityWeights) } : {})
    });
  }

  dispatch(triggers) {
    if (this.strategy === 'dynamic' && triggers.length) this.reassess(triggers);
    while (true) {
      const allocation = this.nextAllocation();
      if (!allocation) break;
      this.startTrip(allocation.incident, allocation.resource, allocation);
    }
  }

  nextAllocation() {
    if (this.aging.enabled) {
      const weights = new Map(this.incidents.map(i => [i.id, schedulingWeight(i, this.clock, this.aging, this.priorityWeights)]));
      const incident = this.incidents.filter(i => i.status === 'PENDING')
        .sort((a, b) => compareAgedIncidents(a, b, weights, this.priorityWeights))[0];
      const resource = incident && findClosestAvailableResource(incident, this.resources);
      return resource ? assignResource(incident, resource) : null;
    }
    if (this.strategy === 'priority' || this.strategy === 'dynamic') {
      return allocateResource(this.incidents, this.resources);
    }
    const pending = this.incidents.filter(incident => incident.status === 'PENDING').sort(byArrival);
    const available = this.resources.filter(resource => resource.status === 'AVAILABLE');
    if (!pending.length || !available.length) return null;
    if (this.strategy === 'fcfs') return assignResource(pending[0], available[0]);

    // Nearest Resource First selects the closest pair across the queue.
    let best = null;
    for (const incident of pending) {
      const resource = findClosestAvailableResource(incident, available);
      const distance = calculateDistance(resource, incident);
      if (!best || distance < best.distance) best = { incident, resource, distance };
    }
    return assignResource(best.incident, best.resource);
  }

  detach(resource) {
    if (resource.status !== 'EN_ROUTE') throw new RangeError('Only an en-route ambulance can be detached.');
    const incident = this.incidentById(resource.assignedIncidentId);
    if (!incident || incident.assignedResourceId !== resource.id || incident.status !== 'ASSIGNED') {
      throw new RangeError('Cannot detach an inconsistent ambulance–incident assignment.');
    }
    incident.status = 'PENDING';
    incident.assignedResourceId = null;
    resource.assignedIncidentId = null;
    resource.trip = null;
    resource.status = 'AVAILABLE';
    return incident;
  }

  reassess(triggers) {
    const { change, ...costs } = planReallocation(this);
    let reason = 'No eligible change';
    const candidate = change ? {
      redirectedResourceId: change.redirected.id,
      originalIncidentId: change.redirected.assignedIncidentId,
      targetIncidentId: change.target.id,
      replacementResourceId: change.replacement?.id ?? null
    } : null;

    if (costs.shouldReallocate) {
      reason = change.replacement ? 'Transfer to an available ambulance' : 'Divert an en-route ambulance';
    } else if (change) {
      reason = 'Retain assignments because switching does not lower cost';
    }
    if (costs.protection) reason = costs.protection;
    this.lastDecision = {
      ...costs, at: this.clock, reason, triggers, candidate, switchingPenalty: this.switchingPenalty,
      ...(this.aging.enabled ? { aging: this.aging } : {})
    };
    this.record('decision', reason, this.lastDecision);

    if (costs.shouldReallocate) {
      const displaced = this.detach(change.redirected);
      if (!change.replacement) displaced.displacementCount++;
      this.startTrip(change.target, change.replacement ?? change.redirected, undefined, true);
      this.reallocations++;
    }
  }

  changeAvailability(resourceId, available, recoveryAt = null) {
    if (!this.setAvailability(resourceId, available, recoveryAt)) return;
    this.dispatch([available ? 'resource available' : 'resource unavailable']);
    this.finishImmediateTransitions();
  }

  setAvailability(resourceId, available, recoveryAt = null) {
    const resource = this.resources.find(unit => unit.id === resourceId);
    if (!resource) throw new RangeError('Unknown ambulance.');
    if (available) {
      if (resource.status !== 'UNAVAILABLE') return false;
      resource.recoveryAt = null;
      if (resource.remainingService !== null) {
        resource.serviceEndsAt = this.clock + resource.remainingService;
        resource.remainingService = null;
        resource.status = 'SERVICING';
      } else {
        resource.status = 'AVAILABLE';
      }
      this.record('recovery', `${resource.id} recovered · ${resource.status}`);
      return true;
    }

    if (resource.status === 'UNAVAILABLE') return false;
    if (resource.status === 'EN_ROUTE') {
      const incident = this.detach(resource);
      this.breakdownDisplacements++;
      this.record('interruption', `${incident.id} returned to the queue after ${resource.id} broke down`);
    }
    if (resource.status === 'SERVICING') {
      resource.remainingService = resource.serviceEndsAt - this.clock;
      resource.serviceEndsAt = null;
    }
    resource.status = 'UNAVAILABLE';
    resource.recoveryAt = recoveryAt;
    this.record('breakdown', `${resource.id} unavailable`);
    return true;
  }

  nextTransition() {
    let at = Infinity;
    for (const resource of this.resources) {
      at = Math.min(at, resource.trip?.arrivesAt ?? Infinity, resource.serviceEndsAt ?? Infinity,
        resource.recoveryAt ?? Infinity);
    }
    return at;
  }

  advancePositions(at) {
    const elapsed = at - this.clock;
    for (const resource of this.resources) {
      if (resource.status === 'EN_ROUTE' || resource.status === 'SERVICING') {
        resource.busyMinutes += elapsed;
      }
      if (resource.trip && at > resource.trip.startedAt) {
        const { origin, startedAt, arrivesAt } = resource.trip;
        const target = this.incidentById(resource.assignedIncidentId);
        const fraction = Math.min(1, (at - startedAt) / (arrivesAt - startedAt));
        resource.latitude = origin.latitude + fraction * (target.latitude - origin.latitude);
        resource.longitude = origin.longitude + fraction * (target.longitude - origin.longitude);
      }
    }
    this.clock = at;
  }

  releaseAndArrive() {
    const triggers = new Set();
    for (const resource of this.resources) {
      if (resource.trip?.arrivesAt === this.clock) {
        const incident = this.incidentById(resource.assignedIncidentId);
        resource.latitude = incident.latitude;
        resource.longitude = incident.longitude;
        resource.trip = null;
        resource.status = 'SERVICING';
        resource.serviceEndsAt = this.clock + incident.serviceDuration;
        incident.status = 'IN_SERVICE';
        incident.responseAt = this.clock;
        this.record('arrival', `${resource.id} arrived at ${incident.id}`);
      }
      if (resource.serviceEndsAt === this.clock) {
        const incident = this.incidentById(resource.assignedIncidentId);
        incident.status = 'COMPLETED';
        incident.assignedResourceId = null;
        incident.completionTime = this.clock;
        resource.status = 'AVAILABLE';
        resource.serviceEndsAt = null;
        resource.assignedIncidentId = null;
        triggers.add('service completed');
        this.record('completion', `${resource.id} completed ${incident.id}`);
      }
      if (resource.recoveryAt === this.clock) {
        this.setAvailability(resource.id, true);
        triggers.add('resource available');
      }
    }
    return triggers;
  }

  finishImmediateTransitions() {
    while (this.nextTransition() === this.clock) {
      this.dispatch([...this.releaseAndArrive()]);
    }
  }

  advanceTo(target) {
    if (!Number.isFinite(target) || target < this.clock) throw new RangeError('Invalid simulation time.');
    while (true) {
      const at = Math.min(this.nextTransition(), this.events[this.eventIndex]?.at ?? Infinity);
      if (at > target) break;
      this.advancePositions(at);
      const triggers = this.releaseAndArrive();
      while (this.events[this.eventIndex]?.at === at) {
        const event = this.events[this.eventIndex++];
        if (event.type === 'incident') {
          if (this.registerIncident(event.incident).priority === 'CRITICAL') triggers.add('critical incident');
          else if (this.aging.enabled) triggers.add('incident reported');
        } else if (this.setAvailability(event.resourceId, false, event.recoveryAt)) {
          triggers.add('resource unavailable');
        }
      }
      this.dispatch([...triggers]);
    }
    this.advancePositions(target);
  }
}

module.exports = { Simulation, STRATEGIES, DEFAULT_AVERAGE_SPEED };

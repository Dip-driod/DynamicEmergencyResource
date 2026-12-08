const RESOURCES = [
  { id: 'AMB-101', latitude: 26.183, longitude: 91.734 },
  { id: 'AMB-202', latitude: 26.145, longitude: 91.788 },
  { id: 'AMB-303', latitude: 26.148, longitude: 91.676 }
];
const CENTER = [26.16, 91.746];
const BOUNDS = {
  minLatitude: 26.12, maxLatitude: 26.192,
  minLongitude: 91.662, maxLongitude: 91.815
};
const MANUAL_BOUNDS = {
  minLatitude: -90, maxLatitude: 90,
  minLongitude: -180, maxLongitude: 180
};
const SCENARIOS = {
  normal: 'Normal demand',
  critical: 'Sudden critical incident',
  breakdown: 'Ambulance breakdown',
  high: 'High demand · limited fleet'
};
const SCENARIO_DESCRIPTIONS = {
  normal: 'Steady incident arrivals across a typical demand period.',
  critical: 'A sudden critical call joins the regular incident stream.',
  breakdown: 'A regular incident stream with one ambulance temporarily unavailable.',
  high: 'A surge of incidents arrives while only two ambulances are in the fleet.'
};
const MANUAL_PRESETS = {
  custom: {
    label: 'Custom — User Controlled',
    description: 'Start with an empty fleet and create incidents and breakdowns yourself.',
    instructions: 'Report calls and use Break down/Restore in the ambulance table.',
    fleetSize: 3
  },
  normal: {
    label: 'Normal Demand',
    description: 'A three-ambulance setup for steady, user-reported calls.',
    instructions: 'Add incidents manually; no calls are preloaded.',
    fleetSize: 3
  },
  critical: {
    label: 'Sudden Critical Incident',
    description: 'A three-ambulance setup for demonstrating a critical call.',
    instructions: 'Report routine calls, then manually add a CRITICAL incident.',
    fleetSize: 3
  },
  breakdown: {
    label: 'Ambulance Breakdown',
    description: 'A three-ambulance setup to demonstrate unit unavailability.',
    instructions: 'Use Break down/Restore; all units start available.',
    fleetSize: 3
  },
  high: {
    label: 'High Demand — Limited Fleet',
    description: 'A limited two-ambulance fleet for user-created high demand.',
    instructions: 'Report multiple incidents manually; none are preloaded.',
    fleetSize: 2
  }
};

// LCG with fixed 32-bit state. Generate each scenario once and replay it.
function randomSource(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function createScenario(name, seed) {
  if (!Object.hasOwn(SCENARIOS, name)) throw new RangeError('Unknown scenario.');
  const random = randomSource(seed);
  const highDemand = name === 'high';
  const resources = RESOURCES.slice(0, highDemand ? 2 : 3);
  const events = [];
  function incidentEvent(at, priority) {
    return {
      at, type: 'incident', incident: {
        id: `INC-${String(events.length + 1).padStart(3, '0')}`,
        priority,
        latitude: BOUNDS.minLatitude + random() * (BOUNDS.maxLatitude - BOUNDS.minLatitude),
        longitude: BOUNDS.minLongitude + random() * (BOUNDS.maxLongitude - BOUNDS.minLongitude),
        serviceDuration: 6 + Math.floor(random() * 10)
      }
    };
  }

  for (let index = 0; index < (highDemand ? 28 : 10); index++) {
    const draw = random();
    const priority = draw < 0.15 ? 'CRITICAL' : draw < 0.40 ? 'HIGH' : draw < 0.75 ? 'MEDIUM' : 'LOW';
    events.push(incidentEvent(1 + index * (highDemand ? 1.5 : 6) + random() * 1.4, priority));
  }

  if (name === 'critical') events.push(incidentEvent(11, 'CRITICAL'));
  if (name === 'breakdown') {
    events.push({ at: 10, type: 'breakdown', resourceId: resources[seed % resources.length].id, recoveryAt: 28 });
  }
  return { resources, events, horizon: 90 };
}

function createManualScenario(name = 'custom') {
  if (!Object.hasOwn(MANUAL_PRESETS, name)) throw new RangeError('Unknown manual demonstration preset.');
  return { resources: RESOURCES.slice(0, MANUAL_PRESETS[name].fleetSize), events: [], horizon: 90 };
}

function createGuidedScenario() {
  const criticalAt = 2;
  // Three longer trips fill the fleet. The critical call is near AMB-101's
  // route at minute two, so the usual cost comparison can justify a diversion.
  const reports = [
    [0, 'LOW', 26.187, 91.778],
    [0, 'LOW', 26.127, 91.802],
    [0, 'LOW', 26.126, 91.705],
    [criticalAt, 'CRITICAL', 26.177, 91.747]
  ];
  return {
    ...createManualScenario(),
    criticalAt,
    events: reports.map(([at, priority, latitude, longitude], index) => ({
      at, type: 'incident', incident: {
        id: `GUIDE-00${index + 1}`, priority, latitude, longitude, serviceDuration: 8
      }
    }))
  };
}

function createStarvationScenario() {
  // Nearby critical calls repeatedly interrupt the SAME longer critical trip.
  // Fixed inputs let the dashboard replay both policies without moving reports.
  const resource = RESOURCES[0];
  const reports = [
    [0, 'STARVE-OLD', resource.longitude + 0.09],
    ...Array.from({ length: 4 }, (_, index) =>
      [1 + 2 * index, `STARVE-NEW-${index + 1}`, resource.longitude + 0.0058 * (index + 1)])
  ];
  return {
    resources: [resource], horizon: 90, reviewAt: 5,
    events: reports.map(([at, id, longitude]) => ({
      at, type: 'incident', incident: {
        id, priority: 'CRITICAL', latitude: resource.latitude, longitude, serviceDuration: 1
      }
    }))
  };
}

module.exports = {
  CENTER, BOUNDS, MANUAL_BOUNDS, SCENARIOS, SCENARIO_DESCRIPTIONS, MANUAL_PRESETS,
  createScenario, createManualScenario, createGuidedScenario, createStarvationScenario
};

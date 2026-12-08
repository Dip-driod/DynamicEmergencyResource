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

function createManualScenario() {
  return { resources: RESOURCES, events: [], horizon: 90 };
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

module.exports = {
  CENTER, BOUNDS, MANUAL_BOUNDS, SCENARIOS, createScenario, createManualScenario, createGuidedScenario
};

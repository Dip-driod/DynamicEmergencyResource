const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateDistance } = require('./allocation');
const { travelMinutes, predictRelease, estimateResponseMinutes } = require('./response-time');

test('travel estimates use Haversine distance and configurable speed', () => {
  const from = { latitude: 26.14, longitude: 91.72 };
  const to = { latitude: 26.17, longitude: 91.76 };
  assert.equal(travelMinutes(from, to, 60), calculateDistance(from, to));
  assert.equal(travelMinutes(from, to, 30), 2 * travelMinutes(from, to, 60));
  assert.equal(travelMinutes(from, from, 45), 0);
  assert.throws(() => travelMinutes(from, to, 0), RangeError);
});

test('forecast uses destination, remaining service and known recovery', () => {
  const here = { latitude: 26.14, longitude: 91.72, serviceDuration: 8 };
  const there = { latitude: 26.17, longitude: 91.76 };
  const unit = { ...here, status: 'EN_ROUTE', trip: { arrivesAt: 14 } };
  const forecast = predictRelease(unit, here, 10);
  assert.equal(estimateResponseMinutes(forecast, there, 10, 30), 12 + travelMinutes(here, there, 30));
  unit.status = 'SERVICING';
  unit.serviceEndsAt = 17;
  assert.equal(predictRelease(unit, here, 10).at, 17);
  unit.status = 'UNAVAILABLE';
  unit.recoveryAt = 20;
  unit.remainingService = 7;
  assert.equal(predictRelease(unit, here, 10).at, 27);
  unit.recoveryAt = null;
  assert.equal(predictRelease(unit, here, 10).at, Infinity);
});

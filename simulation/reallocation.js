const PRIORITY_WEIGHTS = Object.freeze({
  CRITICAL: 10,
  HIGH: 5,
  MEDIUM: 3,
  LOW: 1
});

const DEFAULT_SWITCHING_PENALTY = 5;

function priorityWeightsOptions(weights = PRIORITY_WEIGHTS) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    throw new RangeError('Invalid priority weights.');
  }
  const merged = { ...PRIORITY_WEIGHTS, ...weights };
  const keys = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  for (const key of keys) {
    if (!Number.isFinite(merged[key]) || merged[key] <= 0 || merged[key] > 100) {
      throw new RangeError('Priority weights must be positive numbers up to 100.');
    }
  }
  if (!(merged.CRITICAL >= merged.HIGH && merged.HIGH >= merged.MEDIUM && merged.MEDIUM >= merged.LOW)) {
    throw new RangeError('Priority weights must remain non-increasing from CRITICAL to LOW.');
  }
  return Object.freeze({
    CRITICAL: merged.CRITICAL,
    HIGH: merged.HIGH,
    MEDIUM: merged.MEDIUM,
    LOW: merged.LOW
  });
}

function getPriorityWeight(priority, weights = PRIORITY_WEIGHTS) {
  return (weights ?? PRIORITY_WEIGHTS)[priority] || 0;
}

// WeightedDelay(i) = PriorityWeight(i) * PredictedResponseTime(i)
function calculateWeightedDelay(priority, responseTime) {
  return getPriorityWeight(priority) * responseTime;
}

// C_stay = sum(WeightedDelay(i)) for the current assignments.
function calculateStayCost(assignments, priorityWeights = PRIORITY_WEIGHTS) {
  return assignments.reduce(
    (totalCost, assignment) => totalCost
      + (assignment.effectiveWeight ?? getPriorityWeight(assignment.priority, priorityWeights)) * assignment.responseTime,
    0
  );
}

// C_switch = sum(WeightedDelay(i)) for the new assignments + switching penalty.
function calculateSwitchCost(
  assignments,
  switchingPenalty = DEFAULT_SWITCHING_PENALTY,
  priorityWeights = PRIORITY_WEIGHTS
) {
  return assignments.reduce(
    (totalCost, assignment) => totalCost
      + (assignment.effectiveWeight ?? getPriorityWeight(assignment.priority, priorityWeights)) * assignment.responseTime,
    switchingPenalty
  );
}

function shouldReallocate(stayCost, switchCost) {
  return switchCost < stayCost;
}

function evaluateReallocation(
  stayAssignments,
  switchAssignments,
  switchingPenalty = DEFAULT_SWITCHING_PENALTY,
  priorityWeights = PRIORITY_WEIGHTS
) {
  const stayCost = calculateStayCost(stayAssignments, priorityWeights);
  const switchCost = calculateSwitchCost(switchAssignments, switchingPenalty, priorityWeights);
  const improvement = stayCost - switchCost;

  return {
    shouldReallocate: shouldReallocate(stayCost, switchCost),
    stayCost,
    switchCost,
    improvement
  };
}

module.exports = {
  PRIORITY_WEIGHTS,
  DEFAULT_SWITCHING_PENALTY,
  priorityWeightsOptions,
  getPriorityWeight,
  calculateWeightedDelay,
  calculateStayCost,
  calculateSwitchCost,
  shouldReallocate,
  evaluateReallocation
};

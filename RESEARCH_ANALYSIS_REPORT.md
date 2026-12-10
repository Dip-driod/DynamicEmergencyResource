# Research Analysis Report: Sensitivity, Ablation & Benchmark Evaluation

**Project:** Dynamic Emergency Resource Coordination under Changing Conditions (Guwahati Simulation)  
**Team:** Silicon Squad | Assam down town University | B.Tech CSE  
**Generated:** 2026-12-10T18:30:28.102Z | **Node.js:** v20.19.2 | **Platform:** win32 x64

> This report contains the exact verified experimental setup, formulas, run counts, full summary tables, trade-offs, and negative/mixed findings from `results/`. You can paste or upload this file to ChatGPT to walk through any metric, table, or finding.

---

## 1. Experimental Setup & Core Model

- **Geography & Travel:** Synthetic incidents sampled uniformly within the Guwahati bounding box (lat 26.12–26.192, lon 91.662–91.815). Travel uses straight-line Haversine distance at **35 km/h** (`travel_minutes = 60 * distance_km / 35`).
- **Horizon & Service:** **90 simulated minutes** per run; service durations are uniformly sampled integers **6–15 minutes**.
- **Scenarios (4):**
  - `normal`: 10 calls (~6 min apart), 3 ambulances.
  - `critical`: 10 normal calls + 1 sudden `CRITICAL` call at minute 11, 3 ambulances.
  - `breakdown`: 10 normal calls + 1 seeded ambulance unavailable from minute 10 to 28, 3 ambulances.
  - `high`: 28 calls (~1.5 min apart), **2 ambulances** (simultaneously changes call volume and fleet size).
- **Seeds:** Training/benchmark seeds **1001–1030** (30 seeds per scenario, deterministic paired inputs verified via SHA-256 `inputHash`). Held-out validation uses unused seeds **2001–2030** (30 seeds).
- **Reference Evaluation Weights:** `weightedDelay` is **always** scored with fixed medical weights **(Critical=10, High=5, Medium=3, Low=1)**, even when the dispatch policy uses aging or modified priority weights. Unreached calls contribute their elapsed wait at the 90-minute cutoff; switching penalty is excluded from `weightedDelay`.
- **Safeguarded Aging Defaults (Dynamic V2):** `agingFactor (α) = 0.1`, `switchingPenalty (P) = 5`, `maxDisplacements = 2` (voluntary diversions per incident), `maxCriticalDelayIncrease = 2` min, `nonCriticalWeightCap = 9`.
- **Exact Run Counts & Deduplication:**
  - Baseline benchmark: 4 strategies × 4 scenarios × 30 seeds = **480 runs** (16 summary rows).
  - Sensitivity sweeps: 27 parameter-setting entries across 6 sweeps (including 6 shared default points) deduplicate to **22 unique configurations × 4 scenarios × 30 seeds = 2640 executed runs** (108 summary rows).
  - Excluded sweep value: `maxDisplacements = unlimited` was excluded because `agingOptions()` enforces integer `0–100` (disabling all safeguards is tested separately as `aging_only` in the ablation study).
  - Ablation study: 3 variants × 4 scenarios × 30 seeds = **360 runs** (120 new `aging_only` runs + 240 matching `aging-comparison` baselines).
  - Held-out validation: 2 candidates × 4 scenarios × 30 seeds = **240 runs** (seeds 2001–2030).

---

## 2. Baseline Strategy Comparison (480 Runs, Seeds 1001–1030)

| Scenario | Strategy | Fixed-Weight Delay | Mean Response (min) | Critical Response (min) | Unassigned | Mean Not Reached | Reallocations | Utilisation | Overall Reach | Critical Reach |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| normal | fcfs | 569.42 | 13.79 | 12.76 | 0.00 | 0.00 | 0.00 | 76.66% | 300/300 (100.0%) | 40/40 (100.0%) |
| normal | nearest | 501.59 | 11.75 | 11.97 | 0.00 | 0.03 | 0.00 | 72.64% | 299/300 (99.7%) | 40/40 (100.0%) |
| normal | priority | 514.46 | 12.14 | 12.59 | 0.00 | 0.07 | 0.00 | 73.88% | 298/300 (99.3%) | 40/40 (100.0%) |
| normal | dynamic | 382.26 | 10.25 | 7.71 | 0.00 | 0.00 | 2.43 | 70.01% | 300/300 (100.0%) | 40/40 (100.0%) |
| critical | fcfs | 837.68 | 16.68 | 13.69 | 0.00 | 0.20 | 0.00 | 82.80% | 324/330 (98.2%) | 70/70 (100.0%) |
| critical | nearest | 645.01 | 12.77 | 11.76 | 0.00 | 0.00 | 0.00 | 77.43% | 330/330 (100.0%) | 70/70 (100.0%) |
| critical | priority | 701.64 | 14.61 | 11.92 | 0.00 | 0.07 | 0.00 | 81.17% | 328/330 (99.4%) | 70/70 (100.0%) |
| critical | dynamic | 515.55 | 12.31 | 7.11 | 0.00 | 0.03 | 3.13 | 76.69% | 329/330 (99.7%) | 70/70 (100.0%) |
| breakdown | fcfs | 758.46 | 18.21 | 17.40 | 0.00 | 0.17 | 0.00 | 77.13% | 295/300 (98.3%) | 40/40 (100.0%) |
| breakdown | nearest | 590.73 | 13.72 | 13.79 | 0.00 | 0.03 | 0.00 | 71.68% | 299/300 (99.7%) | 40/40 (100.0%) |
| breakdown | priority | 609.33 | 15.25 | 13.62 | 0.00 | 0.03 | 0.00 | 74.44% | 299/300 (99.7%) | 40/40 (100.0%) |
| breakdown | dynamic | 488.37 | 13.32 | 8.22 | 0.00 | 0.00 | 2.37 | 70.76% | 300/300 (100.0%) | 40/40 (100.0%) |
| high | fcfs | 6251.26 | 36.96 | 39.24 | 18.57 | 19.60 | 0.00 | 97.29% | 252/840 (30.0%) | 38/119 (31.9%) |
| high | nearest | 5576.80 | 27.28 | 26.19 | 14.83 | 15.43 | 0.00 | 97.29% | 377/840 (44.9%) | 49/119 (41.2%) |
| high | priority | 5276.90 | 28.06 | 21.69 | 18.30 | 19.63 | 0.00 | 97.29% | 251/840 (29.9%) | 113/119 (95.0%) |
| high | dynamic | 4894.00 | 28.43 | 19.30 | 17.07 | 17.93 | 3.23 | 97.29% | 302/840 (36.0%) | 119/119 (100.0%) |

**Key Baseline Takeaways:**
- Across all four scenarios, **Dynamic Cost-Based Reallocation (`dynamic`)** achieves the **lowest fixed-weight delay** and **100% critical reach coverage** (`119/119` in `high` demand vs `113/119` for `priority`, `49/119` for `nearest`, and `38/119` for `fcfs`).
- **Trade-off in `high` demand:** `dynamic` reduces weighted delay from `5,276.90` (`priority`) to `4,894.00`, while its unweighted mean response across reached calls is slightly higher than `priority` (`28.43` vs `28.06` min), and `nearest` reaches more total calls (`377/840`, `27.28` min mean) by serving nearby low/medium calls while missing more than half of critical calls (`49/119`).

---

## 3. Ablation Study: Isolating Aging vs. Safeguards (360 Runs, Seeds 1001–1030)

Compares: (1) `original` (no aging, no extra safeguards), (2) `aging_only` (`factor=0.1`, `safeguards=false` — no weight cap, no diversion limit, no critical delay guard), and (3) `aging_safeguards` (default V2). Active-service protection stays enabled in all three.

| Scenario | Variant | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Original | Mean Resp (min) | Crit Resp (min) | Low Resp (min) | Max Wait (Mean / Overall Max) | Critical Reach | Low Reach | Reallocs | Vol. Disp | Max Div |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| normal | original | 382.26 ± 101.76 | baseline | 10.25 | 7.71 | 13.85 | 23.19 / 56.37 | 40/40 (100.0%) | 63/63 (100.0%) | 2.43 | 1.27 | 4 |
| normal | aging_only | 357.43 ± 96.10 | -24.83 | 9.82 | 7.70 | 14.33 | 24.43 / 40.51 | 40/40 (100.0%) | 63/63 (100.0%) | 3.43 | 2.07 | 3 |
| normal | aging_safeguards | 362.10 ± 99.24 | -20.15 | 9.93 | 7.67 | 14.28 | 24.35 / 40.51 | 40/40 (100.0%) | 63/63 (100.0%) | 3.30 | 1.90 | 2 |
| critical | original | 515.55 ± 109.86 | baseline | 12.31 | 7.11 | 21.37 | 30.37 / 76.58 | 70/70 (100.0%) | 62/63 (98.4%) | 3.13 | 2.20 | 3 |
| critical | aging_only | 478.90 ± 101.97 | -36.65 | 11.73 | 7.04 | 21.99 | 29.83 / 57.78 | 70/70 (100.0%) | 63/63 (100.0%) | 4.03 | 3.13 | 5 |
| critical | aging_safeguards | 485.73 ± 104.74 | -29.82 | 11.95 | 7.20 | 22.28 | 29.60 / 57.78 | 70/70 (100.0%) | 63/63 (100.0%) | 3.83 | 2.73 | 2 |
| breakdown | original | 488.37 ± 153.27 | baseline | 13.32 | 8.22 | 18.92 | 30.09 / 53.82 | 40/40 (100.0%) | 63/63 (100.0%) | 2.37 | 1.80 | 3 |
| breakdown | aging_only | 432.08 ± 143.55 | -56.29 | 12.54 | 8.93 | 21.89 | 30.24 / 56.54 | 40/40 (100.0%) | 63/63 (100.0%) | 3.10 | 2.67 | 4 |
| breakdown | aging_safeguards | 437.22 ± 150.42 | -51.16 | 12.75 | 8.34 | 22.00 | 30.21 / 54.96 | 40/40 (100.0%) | 63/63 (100.0%) | 2.97 | 2.40 | 2 |
| high | original | 4894.00 ± 732.24 | baseline | 28.43 | 19.30 | 10.08 | 85.21 / 87.75 | 119/119 (100.0%) | 3/192 (1.6%) | 3.23 | 3.17 | 4 |
| high | aging_only | 4878.59 ± 837.25 | -15.42 | 27.29 | 23.05 | 22.92 | 85.38 / 88.90 | 114/119 (95.8%) | 5/192 (2.6%) | 6.43 | 6.33 | 5 |
| high | aging_safeguards | 4796.31 ± 774.19 | -97.70 | 26.89 | 15.70 | 66.39 | 85.69 / 88.90 | 117/119 (98.3%) | 4/192 (2.1%) | 4.63 | 4.40 | 2 |

**Key Ablation Takeaways (Including Negative & Mixed Findings):**
- **In non-overloaded scenarios (`normal`, `critical`, `breakdown`):** Both `aging_only` and `aging_safeguards` reduce fixed-weight delay (`-5.27%` to `-11.53%`), reduce overall largest wait in `normal` (`56.37 → 40.51` min) and `critical` (`76.58 → 57.78` min), and maintain 100% reach across all priorities.
- **Why safeguards matter under overload (`high` demand):** Without safeguards, `aging_only` lets aged non-critical calls outrank and divert critical calls, **doubling reallocations (`3.23 → 6.43`)**, **dropping critical coverage (`119/119 → 114/119`)**, and **worsening critical response (`19.30 → 23.05` min)**.
- **Remaining limitations of `aging_safeguards` in `high` demand:** Safeguards recover critical response (`15.70` min) and lower weighted delay (`4,894.00 → 4,796.31`), **but** still leave 2 critical calls unreached (`117/119`), lower total reached calls (`289/840` vs `302/840` in `original`), and barely change low-priority coverage (`4/192` vs `3/192`). Note that the jump in `lowResponseMinutes` (`10.08 → 66.39` min) reflects only the `3/192` vs `4/192` reached low-priority calls (across 3/30 runs).

---

## 4. One-Factor-at-a-Time Sensitivity Analysis (2,640 Runs, Seeds 1001–1030)

Each sweep starts from safeguarded V2 defaults (`α=0.1, P=5, maxDisplacements=2, maxCriticalDelayIncrease=2, nonCriticalWeightCap=9, weights=(10,5,3,1)`) and varies one parameter.

### Scenario: `normal`

| Parameter | Setting | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Default | % WD Gain | Mean Resp | Crit Resp | Low Resp | Crit Reach | Low Reach | Reallocs |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| agingFactor | 0 | 360.36 ± 101.32 | -1.74 | 0.48% | 10.06 | 7.61 | 14.38 | 40/40 | 63/63 | 3.30 |
| agingFactor | 0.05 | 362.21 ± 100.01 | 0.11 | -0.03% | 9.92 | 7.68 | 13.41 | 40/40 | 63/63 | 3.13 |
| agingFactor | 0.1 **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| agingFactor | 0.2 | 367.32 ± 94.70 | 5.22 | -1.44% | 9.94 | 8.00 | 13.17 | 40/40 | 63/63 | 3.20 |
| agingFactor | 0.5 | 376.61 ± 100.71 | 14.51 | -4.01% | 9.81 | 8.17 | 11.81 | 40/40 | 63/63 | 2.60 |
| switchingPenalty | 0 | 363.83 ± 101.78 | 1.73 | -0.48% | 9.98 | 7.68 | 13.66 | 40/40 | 63/63 | 3.57 |
| switchingPenalty | 5 **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| switchingPenalty | 10 | 361.12 ± 95.03 | -0.98 | 0.27% | 9.89 | 7.74 | 13.79 | 40/40 | 63/63 | 2.90 |
| switchingPenalty | 15 | 359.84 ± 96.19 | -2.27 | 0.63% | 9.71 | 7.76 | 13.47 | 40/40 | 63/63 | 2.47 |
| switchingPenalty | 20 | 365.79 ± 96.60 | 3.69 | -1.02% | 9.76 | 7.89 | 12.94 | 40/40 | 63/63 | 2.27 |
| maxDisplacements | 1 | 371.53 ± 105.02 | 9.42 | -2.60% | 9.98 | 8.48 | 13.32 | 40/40 | 63/63 | 3.23 |
| maxDisplacements | 2 **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| maxDisplacements | 3 | 358.67 ± 97.49 | -3.43 | 0.95% | 9.86 | 7.65 | 14.28 | 40/40 | 63/63 | 3.37 |
| maxDisplacements | 4 | 358.67 ± 97.49 | -3.43 | 0.95% | 9.86 | 7.65 | 14.28 | 40/40 | 63/63 | 3.37 |
| maxCriticalDelayIncrease | 0 | 362.10 ± 99.24 | -0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| maxCriticalDelayIncrease | 1 | 362.10 ± 99.24 | -0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| maxCriticalDelayIncrease | 2 **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| maxCriticalDelayIncrease | 3 | 361.54 ± 98.31 | -0.56 | 0.15% | 9.91 | 7.72 | 14.33 | 40/40 | 63/63 | 3.37 |
| maxCriticalDelayIncrease | 5 | 361.54 ± 98.31 | -0.56 | 0.15% | 9.91 | 7.72 | 14.33 | 40/40 | 63/63 | 3.37 |
| nonCriticalWeightCap | 6 | 362.10 ± 99.24 | -0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| nonCriticalWeightCap | 7 | 362.10 ± 99.24 | -0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| nonCriticalWeightCap | 8 | 362.10 ± 99.24 | -0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| nonCriticalWeightCap | 9 **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| priorityWeights | (10,5,3,1) **(default)** | 362.10 ± 99.24 | 0.00 | 0.00% | 9.93 | 7.67 | 14.28 | 40/40 | 63/63 | 3.30 |
| priorityWeights | (10,6,4,2) | 361.06 ± 99.50 | -1.04 | 0.29% | 9.90 | 7.71 | 14.37 | 40/40 | 63/63 | 3.30 |
| priorityWeights | (10,4,2,1) | 364.35 ± 94.25 | 2.25 | -0.62% | 9.80 | 7.77 | 12.78 | 40/40 | 63/63 | 3.10 |
| priorityWeights | (10,7,4,1) | 361.10 ± 99.56 | -1.00 | 0.28% | 9.82 | 7.73 | 13.26 | 40/40 | 63/63 | 3.13 |

### Scenario: `critical`

| Parameter | Setting | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Default | % WD Gain | Mean Resp | Crit Resp | Low Resp | Crit Reach | Low Reach | Reallocs |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| agingFactor | 0 | 480.01 ± 108.07 | -5.72 | 1.18% | 12.16 | 7.14 | 24.91 | 70/70 | 62/63 | 3.93 |
| agingFactor | 0.05 | 482.13 ± 105.18 | -3.60 | 0.74% | 12.13 | 7.11 | 23.74 | 70/70 | 63/63 | 3.77 |
| agingFactor | 0.1 **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| agingFactor | 0.2 | 494.35 ± 118.35 | 8.61 | -1.77% | 11.53 | 7.42 | 18.37 | 70/70 | 63/63 | 3.27 |
| agingFactor | 0.5 | 507.92 ± 136.64 | 22.18 | -4.57% | 11.33 | 8.00 | 16.28 | 70/70 | 63/63 | 3.17 |
| switchingPenalty | 0 | 484.46 ± 103.24 | -1.27 | 0.26% | 11.72 | 7.46 | 20.09 | 70/70 | 63/63 | 4.40 |
| switchingPenalty | 5 **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| switchingPenalty | 10 | 483.92 ± 108.50 | -1.81 | 0.37% | 11.80 | 7.07 | 21.52 | 70/70 | 63/63 | 3.30 |
| switchingPenalty | 15 | 489.14 ± 108.11 | 3.41 | -0.70% | 11.77 | 7.26 | 21.25 | 70/70 | 63/63 | 3.00 |
| switchingPenalty | 20 | 493.21 ± 115.76 | 7.48 | -1.54% | 11.71 | 7.37 | 21.06 | 70/70 | 63/63 | 2.57 |
| maxDisplacements | 1 | 497.24 ± 115.66 | 11.51 | -2.37% | 11.92 | 7.36 | 19.86 | 70/70 | 63/63 | 3.57 |
| maxDisplacements | 2 **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxDisplacements | 3 | 485.59 ± 105.56 | -0.14 | 0.03% | 11.91 | 7.25 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxDisplacements | 4 | 485.59 ± 105.56 | -0.14 | 0.03% | 11.91 | 7.25 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxCriticalDelayIncrease | 0 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxCriticalDelayIncrease | 1 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxCriticalDelayIncrease | 2 **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxCriticalDelayIncrease | 3 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| maxCriticalDelayIncrease | 5 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| nonCriticalWeightCap | 6 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| nonCriticalWeightCap | 7 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| nonCriticalWeightCap | 8 | 485.73 ± 104.74 | 0.00 | -0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| nonCriticalWeightCap | 9 **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| priorityWeights | (10,5,3,1) **(default)** | 485.73 ± 104.74 | 0.00 | 0.00% | 11.95 | 7.20 | 22.28 | 70/70 | 63/63 | 3.83 |
| priorityWeights | (10,6,4,2) | 491.23 ± 107.66 | 5.50 | -1.13% | 11.65 | 7.67 | 21.07 | 70/70 | 63/63 | 3.67 |
| priorityWeights | (10,4,2,1) | 499.51 ± 116.51 | 13.78 | -2.84% | 11.68 | 7.40 | 18.07 | 70/70 | 63/63 | 3.57 |
| priorityWeights | (10,7,4,1) | 482.02 ± 110.63 | -3.71 | 0.76% | 11.80 | 7.41 | 22.02 | 70/70 | 63/63 | 3.77 |

### Scenario: `breakdown`

| Parameter | Setting | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Default | % WD Gain | Mean Resp | Crit Resp | Low Resp | Crit Reach | Low Reach | Reallocs |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| agingFactor | 0 | 427.68 ± 145.91 | -9.54 | 2.18% | 12.42 | 8.49 | 22.18 | 40/40 | 62/63 | 3.27 |
| agingFactor | 0.05 | 431.04 ± 148.77 | -6.18 | 1.41% | 12.62 | 8.34 | 22.57 | 40/40 | 63/63 | 3.17 |
| agingFactor | 0.1 **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| agingFactor | 0.2 | 445.73 ± 152.03 | 8.51 | -1.95% | 12.26 | 8.36 | 17.86 | 40/40 | 63/63 | 2.83 |
| agingFactor | 0.5 | 472.62 ± 162.81 | 35.41 | -8.10% | 12.41 | 8.46 | 14.53 | 40/40 | 63/63 | 2.80 |
| switchingPenalty | 0 | 438.63 ± 151.35 | 1.42 | -0.32% | 12.61 | 8.76 | 21.40 | 40/40 | 63/63 | 3.53 |
| switchingPenalty | 5 **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| switchingPenalty | 10 | 435.59 ± 151.59 | -1.63 | 0.37% | 12.51 | 8.21 | 21.11 | 40/40 | 63/63 | 2.80 |
| switchingPenalty | 15 | 440.67 ± 151.16 | 3.45 | -0.79% | 12.37 | 8.63 | 20.08 | 40/40 | 63/63 | 2.53 |
| switchingPenalty | 20 | 448.45 ± 153.03 | 11.24 | -2.57% | 12.59 | 8.79 | 20.32 | 40/40 | 63/63 | 2.23 |
| maxDisplacements | 1 | 450.92 ± 157.43 | 13.71 | -3.13% | 12.99 | 8.71 | 21.52 | 40/40 | 63/63 | 2.97 |
| maxDisplacements | 2 **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| maxDisplacements | 3 | 433.56 ± 150.29 | -3.66 | 0.84% | 12.87 | 8.09 | 22.56 | 40/40 | 63/63 | 3.13 |
| maxDisplacements | 4 | 433.73 ± 150.16 | -3.49 | 0.80% | 12.86 | 8.09 | 22.54 | 40/40 | 63/63 | 3.10 |
| maxCriticalDelayIncrease | 0 | 437.22 ± 150.42 | 0.00 | -0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| maxCriticalDelayIncrease | 1 | 437.22 ± 150.42 | 0.00 | -0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| maxCriticalDelayIncrease | 2 **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| maxCriticalDelayIncrease | 3 | 437.22 ± 150.42 | 0.00 | -0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| maxCriticalDelayIncrease | 5 | 438.75 ± 154.24 | 1.53 | -0.35% | 12.70 | 8.51 | 22.00 | 40/40 | 63/63 | 2.93 |
| nonCriticalWeightCap | 6 | 436.38 ± 147.85 | -0.83 | 0.19% | 12.76 | 8.26 | 22.11 | 40/40 | 63/63 | 2.97 |
| nonCriticalWeightCap | 7 | 437.22 ± 150.42 | 0.00 | -0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| nonCriticalWeightCap | 8 | 437.22 ± 150.42 | 0.00 | -0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| nonCriticalWeightCap | 9 **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| priorityWeights | (10,5,3,1) **(default)** | 437.22 ± 150.42 | 0.00 | 0.00% | 12.75 | 8.34 | 22.00 | 40/40 | 63/63 | 2.97 |
| priorityWeights | (10,6,4,2) | 439.03 ± 152.34 | 1.82 | -0.42% | 12.19 | 9.04 | 20.20 | 40/40 | 63/63 | 3.30 |
| priorityWeights | (10,4,2,1) | 439.03 ± 149.62 | 1.81 | -0.41% | 12.31 | 8.21 | 18.94 | 40/40 | 63/63 | 3.10 |
| priorityWeights | (10,7,4,1) | 433.84 ± 149.35 | -3.38 | 0.77% | 12.63 | 8.60 | 22.36 | 40/40 | 63/63 | 3.27 |

### Scenario: `high`

| Parameter | Setting | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Default | % WD Gain | Mean Resp | Crit Resp | Low Resp | Crit Reach | Low Reach | Reallocs |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| agingFactor | 0 | 4749.94 ± 823.35 | -46.37 | 0.97% | 26.18 | 15.31 | — (0 reached) | 117/119 | 0/192 | 4.47 |
| agingFactor | 0.05 | 4759.22 ± 814.88 | -37.09 | 0.77% | 26.98 | 15.30 | 52.46 | 117/119 | 1/192 | 4.50 |
| agingFactor | 0.1 **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| agingFactor | 0.2 | 4804.62 ± 726.16 | 8.31 | -0.17% | 27.39 | 15.66 | 57.59 | 119/119 | 6/192 | 4.30 |
| agingFactor | 0.5 | 4899.85 ± 706.65 | 103.54 | -2.16% | 28.31 | 15.72 | 48.22 | 117/119 | 15/192 | 4.43 |
| switchingPenalty | 0 | 4773.16 ± 730.25 | -23.15 | 0.48% | 27.26 | 15.44 | 66.39 | 119/119 | 4/192 | 4.80 |
| switchingPenalty | 5 **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| switchingPenalty | 10 | 4815.80 ± 777.38 | 19.50 | -0.41% | 27.32 | 15.70 | 64.45 | 117/119 | 5/192 | 4.20 |
| switchingPenalty | 15 | 4817.90 ± 776.77 | 21.59 | -0.45% | 27.44 | 15.74 | 64.39 | 117/119 | 5/192 | 4.17 |
| switchingPenalty | 20 | 4818.18 ± 776.19 | 21.88 | -0.46% | 27.45 | 15.74 | 64.51 | 117/119 | 5/192 | 4.13 |
| maxDisplacements | 1 | 4875.32 ± 774.49 | 79.02 | -1.65% | 27.91 | 16.61 | 72.88 | 117/119 | 3/192 | 3.77 |
| maxDisplacements | 2 **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| maxDisplacements | 3 | 4766.28 ± 809.19 | -30.02 | 0.63% | 26.90 | 15.27 | 69.48 | 117/119 | 3/192 | 4.67 |
| maxDisplacements | 4 | 4764.05 ± 814.76 | -32.25 | 0.67% | 26.77 | 15.27 | 77.93 | 117/119 | 2/192 | 4.67 |
| maxCriticalDelayIncrease | 0 | 4803.51 ± 781.78 | 7.21 | -0.15% | 26.76 | 15.78 | 66.39 | 117/119 | 4/192 | 4.60 |
| maxCriticalDelayIncrease | 1 | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| maxCriticalDelayIncrease | 2 **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| maxCriticalDelayIncrease | 3 | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| maxCriticalDelayIncrease | 5 | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| nonCriticalWeightCap | 6 | 4796.82 ± 773.11 | 0.52 | -0.01% | 27.15 | 15.74 | 63.89 | 117/119 | 8/192 | 4.77 |
| nonCriticalWeightCap | 7 | 4783.81 ± 778.47 | -12.50 | 0.26% | 27.16 | 15.70 | 63.87 | 117/119 | 8/192 | 4.57 |
| nonCriticalWeightCap | 8 | 4789.83 ± 777.42 | -6.48 | 0.14% | 27.26 | 15.70 | 65.83 | 117/119 | 7/192 | 4.60 |
| nonCriticalWeightCap | 9 **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| priorityWeights | (10,5,3,1) **(default)** | 4796.31 ± 774.19 | 0.00 | 0.00% | 26.89 | 15.70 | 66.39 | 117/119 | 4/192 | 4.63 |
| priorityWeights | (10,6,4,2) | 4793.71 ± 780.00 | -2.60 | 0.05% | 27.31 | 15.75 | 63.33 | 117/119 | 9/192 | 4.67 |
| priorityWeights | (10,4,2,1) | 4775.48 ± 758.03 | -20.83 | 0.43% | 27.62 | 14.98 | 58.98 | 119/119 | 8/192 | 4.43 |
| priorityWeights | (10,7,4,1) | 4776.14 ± 807.26 | -20.17 | 0.42% | 27.32 | 14.73 | 68.43 | 117/119 | 3/192 | 4.47 |

**Key Sensitivity Findings:**
1. **Aging factor (`α`) controls an explicit efficiency–fairness trade-off:** In `high` demand, raising `α` from `0` to `0.5` increases low-priority reach (`0/192 → 1/192 → 4/192 → 6/192 → 15/192`), while monotonically worsening fixed-weight delay (`4,749.90 → 4,899.85`) and mean reached response (`26.18 → 28.31` min). Under `normal`, `critical`, and `breakdown`, `α = 0` or `0.05` yields slightly lower weighted delay than `0.1`, whereas `α = 0.5` worsens weighted delay across all four scenarios.
2. **Switching penalty (`P`) controls assignment stability:** Raising `P` from `0` to `20` steadily suppresses voluntary reallocations (`3.57 → 2.27` in `normal`, `4.40 → 2.57` in `critical`, `4.80 → 4.13` in `high`). Under `high` demand, `P = 0` achieves `119/119` critical coverage (`4,773.21` WD), while `P >= 10` raises weighted delay.
3. **Max voluntary diversions (`maxDisplacements`):** Restricting diversions to `1` per incident consistently **worsens** weighted delay in every scenario (`+2.37%` to `+3.13%` in `critical`/`breakdown`, `+78.99` in `high`) and slows critical response (`16.61` vs `15.70` min in `high`). Allowing `3` or `4` yields modest improvements (`-3.4` to `-32.3` WD) over `2`.
4. **Critical delay threshold (`maxCriticalDelayIncrease`):** Nearly insensitive across these scenarios (`0–5` are identical in `critical`, `0–2` identical in `normal`/`breakdown`, `1–5` identical in `high`), because other safeguards already filter most harmful switches.
5. **Non-critical weight cap (`nonCriticalWeightCap`):** Insensitive in `normal`, `critical`, and `breakdown` because waits rarely exceed the cap when fleet capacity suffices. In `high` demand, tighter caps (`7` or `8`) slightly improve weighted delay (`4,783.76`, `4,789.81` vs `4,796.31`) and raise low-priority reach (`8/192`, `7/192` vs `4/192`).
6. **Priority weights `(C,H,M,L)`:** Evaluated with fixed reference `(10,5,3,1)`, steeper weights `(10,4,2,1)` recover `119/119` critical coverage in `high` demand (`4,775.47` WD, `8/192` low reach), whereas `(10,6,4,2)` raises low reach (`9/192`) at slightly higher weighted delay in `critical`/`breakdown`.

---

## 5. Held-Out Validation (240 Runs, Unused Seeds 2001–2030)

Selection criterion on training seeds `1001–1030`: protect critical coverage (`>= default` across all 4 scenarios) and maximize mean relative weighted-delay reduction. The top single-factor candidate was `agingFactor = 0` (`+1.20%` mean weighted-delay gain on training seeds), which keeps safeguards and non-critical arrival reassessment triggers active without weight growth.

| Scenario | Configuration | Fixed-Weight Delay (Mean ± SD) | Δ WD vs Default | Mean Resp | Crit Resp | Low Resp | Critical Reach | Low Reach |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| normal | default | 393.18 ± 114.57 | baseline | 9.86 | 6.14 | 15.89 | 67/67 (100.0%) | 61/61 (100.0%) |
| normal | agingFactor_0 | 393.25 ± 117.07 | 0.07 | 10.09 | 6.16 | 17.39 | 67/67 (100.0%) | 61/61 (100.0%) |
| critical | default | 559.52 ± 131.43 | baseline | 12.50 | 7.02 | 22.03 | 97/97 (100.0%) | 61/61 (100.0%) |
| critical | agingFactor_0 | 548.57 ± 132.40 | -10.95 | 12.52 | 6.96 | 23.96 | 97/97 (100.0%) | 61/61 (100.0%) |
| breakdown | default | 464.67 ± 122.87 | baseline | 12.65 | 5.99 | 20.74 | 67/67 (100.0%) | 61/61 (100.0%) |
| breakdown | agingFactor_0 | 468.23 ± 131.17 | 3.56 | 13.18 | 6.29 | 25.83 | 67/67 (100.0%) | 61/61 (100.0%) |
| high | default | 4859.45 ± 616.29 | baseline | 28.66 | 14.50 | 46.30 | 146/147 (99.3%) | 5/203 (2.5%) |
| high | agingFactor_0 | 4845.16 ± 636.61 | -14.29 | 28.02 | 14.44 | 33.07 | 146/147 (99.3%) | 2/203 (1.0%) |

**Key Validation Finding:** On held-out seeds `2001–2030`, `agingFactor = 0` did **not** uniformly outperform `default` (`α = 0.1`): it was marginally worse in `normal` (`393.25` vs `393.18`) and `breakdown` (`468.23` vs `464.67`), slightly better in `critical` (`548.57` vs `559.52`) and `high` (`4,845.16` vs `4,859.45`), and reduced low-priority reach in `high` demand (`2/203` vs `5/203`). This demonstrates finite-sample variance and confirms that one-factor tuning does not yield a universally superior setting.

---

## 6. Methodological Notes & Limitations

1. **90-minute horizon censoring:** A finite 90-minute trace cannot prove or disprove indefinite starvation; unreached calls are reported as `unassigned` (pending) and `notReached` (pending + en-route).
2. **Confounded high-demand regime:** The `high` scenario simultaneously increases call volume (`10 → 28`) and reduces fleet size (`3 → 2`), so effects cannot be attributed to one factor alone.
3. **No parameter interactions:** One-factor-at-a-time sweeps hold all other parameters at defaults and miss joint interactions.
4. **Synthetic environment:** Straight-line Haversine travel at constant `35 km/h` and uniform Guwahati bounding-box coordinates omit road networks, traffic, hospital handoff delays, and clinical calibration.


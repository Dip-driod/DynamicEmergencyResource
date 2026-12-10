# Dynamic Emergency Resource Coordination under Changing Conditions

A research prototype for comparing ambulance dispatch policies under changing demand and fleet availability. It uses synthetic incidents in the Guwahati area of Assam and a shared, event-driven simulation engine.

## Run locally

Install Node.js 20 or newer. No package installation is required.

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Leaflet is included. The OpenStreetMap basemap requires internet access. The map markers, tables, clock, experiment results and downloads work without the basemap.

```bash
npm test
npm run experiment
npm run experiment -- 50
npm run experiment:aging
# Optional: 50 seeds per scenario, aging factor 0.2
npm run experiment:aging -- 50 0.2
# One-factor-at-a-time sensitivity, 3-way ablation, and held-out validation
npm run experiment:sensitivity
# Optional: custom seed count and start seed (e.g. 2 seeds starting at 1001)
npm run experiment:sensitivity -- 2 1001
```

The original `experiment` command regenerates `experiment-runs.csv` and `experiment-summary.csv`. The separate `experiment:aging` command writes only `aging-comparison-runs.csv` and `aging-comparison-summary.csv`; it never overwrites the original benchmark. The `experiment:sensitivity` command writes `sensitivity-runs.csv`, `sensitivity-summary.csv`, `ablation-runs.csv`, `ablation-summary.csv`, `validation-runs.csv`, `validation-summary.csv`, and `experiment-manifest.json` under `results/` without modifying the original benchmark files. Open [http://127.0.0.1:3000/analytics.html](http://127.0.0.1:3000/analytics.html) (or click **Research analytics** in the header) to inspect interactive charts and tables from the precomputed outputs. Dashboard downloads always use 30 seeds and default experimental settings, independent of console settings. The `PORT` environment variable changes the default port.

## Use the dashboard

The **Simulation mode** selector starts a fresh run whenever you change modes.

| Interface | What it shows or does |
|---|---|
| **Manual Demo Mode** | The default. Three available ambulances and zero incidents. Use **Add incident** to report a call and **Break down** or **Restore** in the ambulance table to change availability. You can add a call while the clock is paused or ready. Use Start or Resume to watch travel and service. |
| **Automatic Simulation Mode** | Select one of four seeded scenarios and a strategy, then click **Reset and apply settings** and **Start**. The scenario reports its scheduled calls and outages as simulated time advances. Strategy comparison, its metric chart and both CSV downloads are in this mode. |
| **Summary cards and clock** | Counts free and occupied ambulances and pending and completed calls. At 1× playback, one wall-clock second advances one simulated minute. The interactive run stops at the 90-minute cutoff. |
| **Guwahati map** | Shows ambulance assignments as dashed lines, distinct fleet markers and coloured incident markers by priority. In manual mode, click anywhere on the map or enter coordinates to place a selected-location marker. Use Center fleet, Fit all markers or Fullscreen to adjust the view. |
| **Ambulances and Incidents** | Shows which unit is assigned, whether a call is still pending and the observed simulated response time after arrival. |
| **Dispatch decisions and Event log** | The latest allocation and considered ambulance stay visible. Open the calculation disclosure for each outstanding incident's predicted response and weighted delay under both plans, plus the single switching penalty. In-service incidents show their fixed observed response and are excluded from reassessment totals. The event log is collapsible. |

Use **Reset and apply settings** to start over or apply a strategy, ambulance travel speed, or switching penalty. Playback speed changes how fast you see the run. Ambulance speed changes the estimated travel time in the model. Interactive runs and benchmark runs are independent.

Manual incident reports accept any valid geographic coordinate (latitude −90 to 90 and longitude −180 to 180). The narrower Guwahati `BOUNDS` remains exclusively for synthetic experimental scenario generation; changing manual report locations does not change benchmark inputs or results.

### Present the guided example

1. In **Manual Demo Mode**, show the three available ambulances and the empty incident table. Click **Run guided demo**. This starts a fresh example using Dynamic Cost-Based Reallocation, 35 km/h and a penalty of 5 weighted minutes.
2. The example dispatches all three ambulances to low-priority calls. After roughly four wall-clock seconds, a critical call arrives at simulation minute 2. The backend pauses at that minute.
3. Point to the highlighted assignment line. AMB-101 is now heading to the critical call, GUIDE-004. Its original low-priority call, GUIDE-001, returns to pending.
4. Click **See the cost calculation**. Keeping assignments costs **254.04 weighted minutes**. Switching costs **46.34**, including the penalty of 5. The critical call's predicted response drops from **23.58 min** to **1.37 min**, while the original call's predicted response rises. Its priority weight of 1 counts the extra wait, and the critical call's weight of 10 counts the larger benefit.
5. Click **Resume** to watch the response. Switch to **Automatic Simulation Mode** and open **Strategy comparison** to show the separately seeded benchmark. Under high demand, dynamic dispatch reduced weighted delay relative to priority-based nearest dispatch, while mean response time among reached calls increased.

### Explain the implementation

- **Tools.** Node.js runs the event engine and the HTTP server. The browser interface uses HTML, CSS and JavaScript. Leaflet draws the map, OpenStreetMap supplies the basemap, and the Node test runner verifies behaviour and benchmark output.
- **Data flow.** The dashboard sends actions to the server and polls for state snapshots. The engine is the source of the clock, assignments, event log and costs. The experiments use the same engine and their own seed-driven inputs.
- **Distance and ETA.** With latitude $\varphi$ and longitude $\lambda$ in radians, Haversine computes $a = \sin^2(\Delta\varphi/2) + \cos\varphi_1\cos\varphi_2\sin^2(\Delta\lambda/2)$. Distance is $d = 2R\operatorname{atan2}(\sqrt{a}, \sqrt{1-a})$, where $R = 6371$ km. Travel time in minutes is $60d/v$ for speed $v$ in km/h. Queue forecasts also account for time until a unit can take the call.
- **Decision rule.** For each plan, multiply each call's predicted response minutes by its priority weight and add the products. Weights are 10, 5, 3 and 1 for Critical, High, Medium and Low. Add the penalty once to the switch plan. Change the assignment only when the resulting switch total is strictly lower.

## What the source contained

The supplied files were restored under `simulation/` using their relative imports. The original Node.js demo used predefined New York incidents, the existing incident and resource models, Haversine distance and priority-based dispatch. It calculated completion from report time plus service duration and dispatched only on incident-arrival ticks. Three original scripts ran successfully, including two that supplied hypothetical decision costs. The original browser dashboard ran a separate local-only simulation.

The extended project reuses Haversine distance, the incident and resource classes, the priority-based allocator and the weighted-delay calculator. The dashboard now displays a single simulation managed by the Node.js backend.

## Simulation method

- **Travel estimate.** Haversine distance in kilometres divided by the average ambulance speed in km/h, multiplied by 60. The default speed is 35 km/h. An ambulance advances continuously by interpolating latitude and longitude along its simulated leg. When it changes destination, the next leg begins at its current interpolated position. This is a straight-line approximation of simulated motion. Routing, traffic and real GPS feeds are outside the model.
- **Clock and lifecycle.** All times are in simulated minutes. A report enters the pending queue. Dispatch links one ambulance to one call. Arrival ends response time and starts service. Completion releases the crew at the incident position. The service interval represents a single protected treatment/transport block. There is no separate hospital leg. At simultaneous timestamps, arrivals, completions and known recoveries are processed first, then scheduled reports and failures, then dispatch.
- **Failure and recovery.** A breakdown interrupts an en-route trip and returns the incident to pending. A breakdown during service pauses the remaining service with the same patient until recovery. Downtime prevents dispatch. Scheduled repairs supply a known recovery time. Manual failures remain unavailable until restored.
- **Ranking and ties.** Priorities are Critical, High, Medium and Low. Equal-ranked incidents use arrival order. Equal-distance ambulances use the configured fleet order. Simultaneous reports use their input order.

| Strategy | Dispatch rule |
|---|---|
| First Come First Serve | Assign the oldest pending call to the first available ambulance in fleet order. |
| Nearest Resource First | Select the shortest distance across all available ambulance and pending incident pairs. Repeat until the queue or the free fleet is empty. Match equal distances by call arrival order and fleet order. |
| Priority-Based Nearest | Select the highest-priority pending incident, then the nearest available ambulance. |
| Dynamic Cost-Based Reallocation | Use priority-based nearest dispatch and evaluate changes to en-route assignments at reassessment events. |

### Reallocation policy

A new critical call, breakdown, recovery or service completion can trigger reassessment. The dynamic policy compares keeping current en-route assignments with two kinds of single change. It can divert one en-route ambulance to a pending call, sending the displaced incident back to the queue. It can also transfer one en-route incident to an idle ambulance and free the original unit. Any forced breakdown displacement happens before the decision, and new bookings are made after it.

Only `EN_ROUTE` ambulances are voluntary reallocation candidates; `SERVICING` ambulances are not. Pausing freezes the simulation clock and does not change service status or eligibility. A servicing ambulance completes its current service before normal dispatch can assign it again.

Each candidate and the stay plan forecast response for the same outstanding incidents. The forecast holds en-route trips in the stay plan and simulates dispatching the remaining queue by priority and distance at each ambulance release. It uses current positions, trip arrival times, service completion times and known recovery times. Forecasts use current demand and current fleet conditions. Future incident reports and breakdowns are excluded until they occur.

Each forecast response equals time already elapsed since the report plus the estimated time still needed, capped at 120 minutes of additional delay per incident. The cap also applies if no ambulance is forecast to reach the incident. Multiply each response by its priority weight (Critical 10, High 5, Medium 3, Low 1) and sum over pending or en-route incidents. Add the switching penalty once to each candidate cost. Its default is 5 weighted minutes. Apply the cheapest candidate only when its cost is strictly lower than the stay cost. Each reassessment logs the trigger, reason, best candidate, stay cost, switch cost and penalty when applicable. An absent switch cost means no eligible candidate exists.

This is a local heuristic that considers one change per reassessment. Its decision cost is a forecast. Experiment weighted delay is measured from the replay, with separate censoring and no switching penalty added.

Equal-priority calls can still justify a diversion: distance to the new call alone is not the objective. The decision compares the weighted responses of all pending and en-route calls under both plans, including where other ambulances will be released. The original policy has no priority aging or maximum-wait guarantee. Repeated critical arrivals can repeatedly displace an older critical call; under sustained demand, this creates a starvation risk even though a finite demonstration may eventually dispatch that call when conditions change.

### Optional aging-based starvation mitigation

**Enable Starvation Mitigation** is off by default. Select the dynamic strategy, enable the toggle, set the aging factor, and select **Reset and apply settings**. This works in both manual and automatic modes. The other three strategies and the original dynamic policy are unchanged when mitigation is disabled. Changing modes starts a fresh default run; the existing guided reallocation example also retains its original settings.

For incident $i$ at simulation time $t$:

$$W_i^{raw}(t) = W_i^{base} + \alpha T_i(t)$$

Here $W_i^{base}$ is **Critical = 10, High = 5, Medium = 3, Low = 1**, and the default experimental aging factor $\alpha$ is **0.1 weight per simulated minute**. $T_i(t)$ is time since the **original report**, including queueing and en-route travel, ending at first patient contact. Dispatch, diversion, transfer and breakdown never reset `arrivalTime`. Medical `priority` is never rewritten. Completed or in-service calls show their frozen report-to-contact wait for explanation, but do not participate in scheduling costs.

Critical incidents use $W_i^{effective}=W_i^{raw}$. With the default safeguards enabled, other priorities use $W_i^{effective}=\min(W_i^{raw}, C)$, where the default non-critical cap $C$ is **9**. The dashboard shows the raw calculation and any cap separately. A low incident waiting 50 minutes has weight $1 + 0.1\times50 = 6$, ahead of a newly reported high incident with weight 5, while remaining below a fresh critical incident with weight 10. The presentation's **Aging Only** configuration explicitly sets `aging.safeguards: false`, disabling the cap and all additional starvation safeguards while retaining active-service protection.

The enabled policy uses effective weights to select pending calls and order forecast queues, retaining the existing nearest-free-ambulance selection and travel calculations. Ties use medical weight, report time, then original input order. At each reassessment it computes **one weight snapshot per incident**, reused in both plans:

$$C_{stay}=\sum_i W_i^{effective}(t)R_i^{stay},\qquad C_{switch}=\sum_i W_i^{effective}(t)R_i^{switch}+P$$

The existing predicted report-to-response times $R$, Haversine distances, 120-minute additional forecast horizon and switching penalty $P$ (default 5) are preserved. Aging is based on elapsed time at the decision, not a plan's predicted future wait; otherwise the two plans would compare different weights for the same incident. With mitigation enabled, **all incident reports**, plus the existing availability/completion events, can trigger reassessment. There is no periodic reassessment solely because the clock advances. Disabling mitigation restores the original critical-report/availability triggers as well as the original queue and costs.

The following safeguards apply when mitigation and `aging.safeguards` are enabled. `safeguards` defaults to `true`, preserving ordinary controls and existing experiments. These are research settings, exposed under **Critical protection and diversion limits**:

| Setting | Default | Allowed range and effect |
|---|---:|---|
| Aging factor (`factor`) | 0.1 | 0–10 weight/min. Zero removes weight growth but leaves the enabled variant's safeguards and triggers active. Use the toggle to reproduce the original policy. |
| Non-critical weight cap (`nonCriticalWeightCap`) | 9 | 5–10. Cannot lower any original base weight or exceed a fresh critical weight. Medical priority breaks equal-weight ties. |
| Critical extra delay (`maxCriticalDelayIncrease`) | 2 min | 0–120. Reject a switch if any outstanding critical incident's forecast response increases by more than this amount relative to stay. |
| Diversion limit (`maxDisplacements`) | 2 | Integer 0–100. Once an incident has lost its ambulance this many times, reject another voluntary diversion away from it, including for older **critical** incidents. |

Additionally, a non-critical call cannot divert an ambulance already heading to a critical call. Only `EN_ROUTE` units are considered: active or breakdown-paused patient service stays protected. Transfers to an available ambulance do not count as displacement because the patient keeps an inbound unit; breakdown displacements are forced events and are counted separately. The report timestamp and diversion count survive reassignment. Every candidate must pass the safeguards and strictly reduce cost, including the original penalty. If every candidate is blocked, the dashboard shows the cheapest blocked candidate's calculation and the reason it was rejected. The limit does not force dispatch of a pending call or make an unavailable unit usable.

Implementation entry point: `new Simulation({ resources, events, strategy: 'dynamic', aging: { enabled: true, factor: 0.1, nonCriticalWeightCap: 9, maxCriticalDelayIncrease: 2, maxDisplacements: 2 } })`. The same `aging` object is accepted by the HTTP `reset` command. Invalid settings and enabling aging for another strategy return an error.

### Guided starvation demonstration

Begin your presentation in the ordinary **Manual Demo Mode**: three available ambulances, zero incidents, and starvation mitigation off. Use the map to report incidents, explain initial allocation and the original stay/switch cost model, and demonstrate breakdown/recovery or the unchanged **Run guided demo** reallocation example. The separate starvation panel does not start any events until you explicitly select **Start Starvation Demo**.

The presentation uses one existing map, the existing incident/ambulance tables, and the existing expandable calculation panel. Ambulances use van icons above the incident layer, with permanent ID, state and destination labels: teal **available**, blue **en route**, purple **servicing**, grey **unavailable**. The icon's pointer remains at the actual geographical position; its body sits above the incident so neither disappears on arrival. No coordinates are shifted. A gold ring identifies `STARVE-OLD`, a cyan ring identifies the newest call, and the original incident's table row stays highlighted. The map fits all predefined locations when a replay starts. During a diversion, a grey dotted line marks the former route and a red dashed line marks the new active destination. The former route disappears on arrival, a subsequent assignment or exit; it is not an additional assignment.

The guided panel beside the map (below it on narrow screens) shows the current stage, before/after destinations, current destination, original status, elapsed wait, voluntary diversions and observed response. It presents the numerical calculation **Effective Weight = Base Weight + Aging Factor × Waiting Time**, followed by the stay/switch costs and a plain English decision. For example, the real minute-5 aged comparison shows **10.50 = 10.00 + 0.10 × 5.00**. The formula and costs retain their reassessment timestamp while the current destination and elapsed wait update live; this prevents a later weight from being mistaken for the weight used in an earlier decision. Green decision text identifies an aging-driven cost decision; purple identifies a safeguard blocking a cheaper switch. Neither mechanism is inferred from colour alone: both are named in the explanation.

Three compact cards below the map keep the configurations' minute-5 decisions, weights and costs side by side throughout the presentation, including before reaching that minute interactively. They are explicitly labelled as matched engine replays, not observations from the current live run. Individual reasons and the detailed mathematical tables are expandable.

| Configuration | Aging | Additional starvation safeguards | Active service |
|---|---|---|---|
| Original Algorithm — Without Aging | Disabled; original fixed weights | Disabled | Protected |
| Aging Only — Without Additional Starvation Safeguards | Factor 0.1/min, without weight caps | Diversion limit, critical-delay allowance and critical-to-noncritical diversion restriction all disabled | Protected |
| Aging + Safeguards — Complete Dynamic V2 | Factor 0.1/min, default non-critical cap 9 | Default two-diversion limit and critical protections | Protected |

**Controls and presentation sequence:**

- **Next Event** immediately advances to the next report, arrival, service completion or observation cutoff and stays paused.
- **Play to Next Event** shows actual engine positions between those same events, then automatically pauses at the outcome. A progress bar shows the approach to the next event. Moving segments take up to six seconds of presentation time; the simulated clock still shows the real simulated interval. You can select **Next Event** during playback to skip to that event.
- **Replay Original**, **Replay with Aging Only** and **Replay with Aging + Safeguards** restart the same sub-example with identical inputs. **Restart Demo** restarts the selected configuration. **Exit Guided Demo** cancels playback and restores an ordinary manual run with three available ambulances, zero incidents and mitigation disabled; it does not restore the previous manual incident history.

1. **Stage 1 — Initial allocation:** select **1. Aging changes the cost decision** and **Original Algorithm — Without Aging**, then **Start Starvation Demo**. At minute 0, point out the gold original incident and its blue assigned ambulance.
2. **Stage 2 — New critical incident:** select **Play to Next Event**. Follow the ambulance towards the original incident before the new critical call appears at minute 1. No manual incident entry is needed.
3. **Stage 3 — Decision:** playback pauses at the actual reallocation outcome. Read the before/after destinations, stay cost, switch cost including the penalty, and reason. Continue to arrival to show the purple servicing ambulance above the incident; continue through service completion to see it head back towards the original call.
4. **Stage 4 — Starvation risk:** continue until the minute-3 call causes a second displacement, then to minute 5 for the third. Point out the original call's increasing wait and diversion count. Each new switch has been cheaper under the original fixed-weight calculation.
5. **Stage 5 — Replay with aging:** select **Replay with Aging Only** and repeat to minute 5. The older incident's weight is now **10 + 0.1 × 5 = 10.5**, and staying is cheaper, with no additional starvation safeguard active. The three comparison cards let you compare the costs without remembering the previous run. Replaying with full safeguards in this first example also retains, but the explanation correctly attributes the cost reversal to aging and notes that a safeguard additionally applies.
6. **Stage 6 — Additional safeguards:** exit, choose **2. A safeguard overrides a cheaper switch**, and compare its three configurations. At minute 5, original and aging-only divert. **Aging + Safeguards** retains after two prior diversions even though switching remains cheaper. The purple explanation identifies the diversion limit, independently of aging's effect on cost.

Continue either event control through service to the 90-minute cutoff, then open **Full observed outcomes and calculation details** below the console for observed response times and final outcomes. The two labelled examples have different final call locations; compare configurations within the same example.
During a guided run, manual incident reports, availability changes, ordinary playback and editable simulation settings are disabled so they cannot change the matched inputs. The backend enforces the same restriction. Changing simulation mode still starts a fresh normal run. The existing guided reallocation demonstration remains available outside the presentation.

**Deterministic inputs:** `simulation/starvation-demo.js` constructs both labelled sub-examples from the existing scenario fixture. Each has one ambulance, AMB-101, initially at **(26.183, 91.734)**, travelling at **35 km/h**. The switching penalty is **5**; every report is **CRITICAL** with **1 simulated minute** of service. Latitude is **26.183** for every incident. These are deliberately synthetic teaching examples, not calibrated clinical cases.

| Report minute | Incident ID | Longitude: cost example | Longitude: safeguard example |
|---:|---|---:|---:|
| 0 | STARVE-OLD | 91.824 | 91.824 |
| 1 | STARVE-NEW-1 | 91.7398 | 91.7398 |
| 3 | STARVE-NEW-2 | 91.7456 | 91.7456 |
| 5 | STARVE-NEW-3 | 91.682 | 91.7514 |

Within each sub-example all three configurations receive identical positions, report times, priorities, service durations, speed, penalty and observation horizon. The different final location between the two labelled sub-examples is intentional. They illustrate different mechanisms and are not pooled as a benchmark.

**Verified engine results at minute 5**, rounded only for display:

| Sub-example | Configuration | Original weight | Stay cost | Switch cost including penalty | Actual decision mechanism |
|---|---|---:|---:|---:|---|
| Cost | Original | 10.00 | 551.13 | 545.49 | Divert: switching is cheaper |
| Cost | Aging only | 10.50 | 559.83 | 566.58 | Retain: aging reverses the cost comparison |
| Cost | Full V2 | 10.50 | 559.83 | 566.58 | Retain: aging already favors staying; a safeguard also applies |
| Safeguard | Original | 10.00 | 432.41 | 189.35 | Divert: switching is cheaper |
| Safeguard | Aging only | 10.50 | 441.12 | 198.56 | Divert: switching is still cheaper |
| Safeguard | Full V2 | 10.50 | 441.12 | 198.56 | Retain: two-diversion limit overrides the cheaper switch |

The expandable final table is generated by running all three configurations through the same engine to minute 90, even if the presenter has only interactively stepped through one configuration so far. It reports original/all voluntary diversions, measured waiting time, observed response if reached, weight and predicted costs at the minute-5 key decision, key assignment outcome, final incident status and the reason. Predictions are not presented as observed response times. In the cost example, the original incident is reached after **42.17 min** under the original policy and **17.41 min** in both aging configurations. In the safeguard example the corresponding observed times are **18.43**, **18.43** and **17.41 min**. These are actual finite replays; they do not show that aging eliminates starvation or guarantees a maximum wait. Protecting the older call can delay newer critical calls.

The controller class `StarvationDemo` exposes deterministic stepping, animated playback and engine-derived snapshots; it never overrides assignments or successful outcomes. During playback, an isolated copy of the current engine advances to intermediate simulated times for display. At the next event, the authoritative engine advances once through the same path as immediate stepping. This preserves exact event states, including floating-point cost and utilisation values, independently of animation frame timing. No frontend interpolation or scripted geographical movement changes the engine positions. `explainDemoDecision` also computes fixed-weight totals on the same candidate forecasts to establish when weight growth itself reverses a decision. The existing two-stage `starvation-demo` HTTP action and scenario fixture remain compatible with earlier tests; the presentation UI uses `starvation-start`, `starvation-next`, `starvation-play`, `starvation-replay`, `starvation-restart` and `starvation-exit`.

## Performance evaluation

Each scenario is generated once per seed and replayed unchanged across all strategies. Default seeds are 1001–1030. Each replay runs for 90 simulated minutes with the same fleet, times, locations, priorities, service durations and failure schedule within a matched seed. All benchmarks use 35 km/h and a switching penalty of 5.

| Scenario | Inputs |
|---|---|
| Normal demand | 10 synthetic calls about six minutes apart, with three ambulances. |
| Sudden critical incident | The same normal calls plus a synthetic critical report at minute 11. |
| Ambulance breakdown | The same normal calls, with one seeded fleet member unavailable from minute 10 through minute 28. |
| High demand with limited resources | 28 synthetic calls about 1.5 minutes apart, with two ambulances. |

A seeded 32-bit linear congruential generator samples locations uniformly within the configured Guwahati bounding box, arrival jitter in the first 1.4 minutes of each interval, service durations from 6 through 15 whole minutes and priorities with frequencies 15% critical, 25% high, 35% medium and 25% low in expectation. The extra critical call has the same location and duration sampling. The positions are synthetic, including locations a real ambulance may be unable to reach.

| Metric | Per-run calculation |
|---|---|
| Average response time | Mean of crew arrival minute minus report minute over reached calls. Includes queueing and travel. |
| Critical response time | Same calculation restricted to critical calls reached by the cutoff. |
| Total weighted delay | Sum over all reported calls of priority weight × minutes from report to first crew arrival or the 90-minute cutoff, whichever is earlier. Unreached calls contribute their observed wait. |
| Unassigned incidents | Count of pending calls without an ambulance at minute 90. |
| Reallocations | Count of approved cost-based assignment changes. Forced breakdown displacements are reported separately. |
| Resource utilisation | Fleet minutes spent en route or actively servicing divided by fleet size × 90, expressed as a percentage. Downtime stays in the denominator and paused care contributes no active minutes. |

An en-route call at cutoff is counted in `notReached` while its existing assignment excludes it from `unassigned`. In-service calls have a response time and contribute to reach counts even if service is unfinished. Runs without an observed response for a metric have a blank CSV cell. Summary means average per-run metrics with an observation and expose the counts of included runs. CSVs provide reach and completion counts so the response means can be read alongside censoring, especially under high demand.

The included experiment outputs contain 480 strategy runs and 16 summary rows. For high demand, dynamic dispatch reduced mean weighted delay from 5,276.90 to 4,894.00 compared with priority-based nearest dispatch, while its mean response across reached calls rose from 28.06 to 28.43 minutes. Nearest Resource First had a lower mean response time of 27.28 minutes and fewer pending unassigned calls than dynamic dispatch in that scenario. These are descriptive results from the synthetic scenarios.

### Separate aging comparison and measured findings

`simulation/aging-experiments.js` adds `dynamic_aging` as a separate experimental variant; it does not add a fifth entry to the original four-strategy benchmark loop. It generates each scenario once per seed and runs original dynamic and dynamic with aging/safeguards on the **same event objects, coordinates, report times, priorities, service durations, fleet, breakdowns and recoveries**. Simulations copy their mutable state. Each paired CSV row records a SHA-256 hash of the shared scenario input plus speed, penalty and aging settings. The default comparison has **120 pairs / 240 runs** (four scenarios × 30 seeds × two variants), with eight summary rows. It is reproducible with `npm run experiment:aging` and available under **Strategy comparison → Original vs aging** in automatic mode.

All measured weighted delays use the **original fixed weights 10/5/3/1 for both algorithms**, with no switching penalty in the evaluation metric. Low-priority response is calculated over reached low calls only. Unreached-by-priority includes pending **and en-route** calls. Maximum observed wait includes reached response times and elapsed waits of unreached calls at the 90-minute cutoff. `maxWaitingMinutes` in the summary is the mean of per-run maxima; `maximumObservedWaitingMinutes` is the single largest observed wait across all 30 runs. Missing response means are blank, not zero; the CSV exposes contributing run counts and reach totals.

The following are actual default-run results, rounded to two decimals. Each cell shows **original → aging with safeguards**. Response metrics are means of per-run means with an observation, not pooled incident means.

| Scenario | Mean response (min) | Critical response (min) | Low response (min) | Mean per-run max wait (min) | Fixed-weight delay |
|---|---:|---:|---:|---:|---:|
| Normal | 10.25 → 9.93 | 7.71 → 7.67 | 13.85 → 14.28 | 23.19 → 24.35 | 382.26 → 362.10 |
| Sudden critical | 12.31 → 11.95 | 7.11 → 7.20 | 21.37 → 22.28 | 30.37 → 29.60 | 515.55 → 485.73 |
| Breakdown | 13.32 → 12.75 | 8.22 → 8.34 | 18.92 → 22.00 | 30.09 → 30.21 | 488.37 → 437.22 |
| High demand | 28.43 → 26.89 | 19.30 → 15.70 | 10.08 → 66.39 | 85.21 → 85.69 | 4,894.00 → 4,796.31 |

| Scenario | Largest observed wait (min) | Reallocations/run | Utilisation (%) | Mean unreached by priority (Critical / High / Medium / Low) |
|---|---:|---:|---:|---|
| Normal | 56.37 → 40.51 | 2.43 → 3.30 | 70.01 → 69.12 | 0 / 0 / 0 / 0 → 0 / 0 / 0 / 0 |
| Sudden critical | 76.58 → 57.78 | 3.13 → 3.83 | 76.69 → 75.89 | 0 / 0 / 0 / 0.03 → 0 / 0 / 0 / 0 |
| Breakdown | 53.82 → 54.96 | 2.37 → 2.97 | 70.76 → 69.46 | 0 / 0 / 0 / 0 → 0 / 0 / 0 / 0 |
| High demand | 87.75 → 88.90 | 3.23 → 4.63 | 97.29 → 97.29 | 0 / 3.53 / 8.10 / 6.30 → 0.07 / 4.00 / 8.03 / 6.27 |

These findings are mixed. Fixed-weight delay and mean reached-call response decrease in these four scenarios, but low-priority response means rise, reallocation frequency increases, and maximum waits do not consistently improve. In high demand, only **3/192 low calls** are reached by the original policy versus **4/192** with mitigation; both low-response summary means draw on only **3/30 runs**. The apparent jump in low response time reflects different, very small reached subsets and is not an unbiased comparison of all low incidents. Critical reach falls from **119/119 to 117/119**, and total reach from **302/840 to 289/840**, despite the lower mean critical response. Unreached counts must be considered alongside response means.

The enabled variant combines weight growth, safeguards and reassessment on non-critical reports. This comparison measures that combined policy, not the isolated causal effect of aging alone. No statistical significance or universal benefit is claimed; parameter sweeps, ablations and longer demand traces remain future research.

### Validation

The suite now contains **86 tests**, all passing via `npm test` (0 failures, 0 skipped; approximately 24.25 seconds on the validation run). All 78 previous tests remain, with eight added playback/map regressions and expanded renderer assertions. New coverage checks exact equality between animated and immediate event states across all three configurations and both examples, actual intermediate engine positions, assignment invariants during playback, skipping/replaying/exiting animation, auto-pause, timestamped formulas and destination history, engine-derived comparison cards, and visible status-specific ambulance icons at unmodified service coordinates. Earlier coverage includes independent aging and safeguard effects, deterministic inputs, active service, weight arithmetic/growth/caps, report-time preservation, allocation/reallocation, critical protection, HTTP/UI output, polling determinism, assignment histories and experimental reproducibility.

The disabled-policy regression regenerates all **480 original runs and 16 summaries in memory** and compares their CSV output byte-for-byte with the original checked-in files. It also explicitly replays all 120 dynamic baselines with mitigation disabled and non-default aging settings, verifying that those settings have no scheduling effect. Both original and aging comparison CSVs remain unchanged. HTTP tests need permission to bind localhost; they pass when run with that access. In addition to renderer test doubles, the updated presentation was checked in an isolated headless Chrome session at **1365 × 1000** and **390 × 844**: actual marker movement before a new call, automatic event pause, a visible purple ambulance at the patient's coordinates with its servicing/destination label, marker-layer ordering, original diversion, aging-only retention, safeguard rejection, numerical formula, persistent comparison cards, final comparison, exit cleanup and a subsequent manual map report all worked. Neither viewport had page-level horizontal overflow, and there were no browser runtime exceptions. Leaflet tooltip cleanup includes its normal fade-out animation.

### Investigation: apparent duplicate ambulance assignments

The reported Manual Demo sequence was tested with six critical incidents: assign three distinct initial calls, advance until all three ambulances are `SERVICING`, manually report three more distinct calls, then observe service completions, allocation and movement. **Duplicate backend assignments or two service arrivals for the same incident ID were not reproduced. The cause of the original observation remains unconfirmed**, because its coordinates, durations and log were unavailable.

Coverage includes simultaneous and staggered completions with aging both disabled and enabled, plus 1,000 seeded variations per aging setting across three geographical areas and varying service durations. At every logged event and between lifecycle transitions, tests verify unique incident/ambulance IDs, reciprocal ownership, trip state and a single arrival/completion per incident. Event histories independently reconstruct ownership from decisions, allocations, arrivals and completions. The Manual Demo HTTP tests exercise the same sequence through the actual reporting controls for both completion patterns and aging settings.

One reproducible staggered fixture deliberately transfers the **second pending incident** between two ambulances. All coordinates below are distinct. Initial reports occur at minute 0 and pending reports at minute 1, after all initial arrivals:

| Incident ID | Latitude | Longitude | Service duration (min) |
|---|---:|---:|---:|
| initial-0 | 26.184 | 91.734 | 12 |
| initial-1 | 26.146 | 91.788 | 5 |
| initial-2 | 26.149 | 91.676 | 12 |
| queued-0 | 26.15 | 91.78 | 8 |
| queued-1 | 26.14 | 91.82 | 8 |
| queued-2 | 26.15 | 91.70 | 8 |

AMB-101 initially heads toward `queued-1`. At approximately minute **14.76**, the cost policy transfers that incident to AMB-202, which has finished its service. AMB-101's old trip is canceled, its assignment is cleared, and it stays at its current position because the other pending calls already have owners. Only AMB-202 records an arrival at `queued-1`. Both aging settings produce this transfer. This demonstrates a valid sequential change of owner, not the reported double arrival.

Map regressions feed real engine snapshots into the existing renderer using Leaflet test doubles. They verify marker positions and assignment labels, exact current route sets, removal of the previous owner's line on transfer, and removal of all lines after completion. A delayed pre-command poll cannot restore an older assignment. Distinct incident IDs at identical coordinates are also tested: they remain separate incidents and markers, though their screen positions overlap. This is a possible source of visual ambiguity, not an established explanation for the user's observation. No frontend rendering defect was reproduced, and map production code was left unchanged during that investigation. The subsequent presentation work adds visual highlighting without changing assignment ownership or movement.

Two separate invariant-enforcement gaps **were reproduced with failing tests before the changes**: calling `assignResource` directly could overwrite an existing assignment, and duplicate incident/ambulance IDs were accepted by the engine. Neither was observed through the six-call Manual Demo path, which generates distinct incident IDs. Assignment now rejects an already-owned incident or occupied ambulance before mutating either object; duplicate IDs are rejected; starting or detaching a trip checks reciprocal ownership. Existing transfers still cancel the old trip before creating the new one. These are targeted guards, not a claim that the unexplained visual observation is fixed. Scheduling mathematics, switching costs, service processing order and both sets of benchmark CSV output remain unchanged.

Tests and fixtures: `simulation/test-assignments.js`, `test/assignment-map.test.js`, `test/helpers/assignment-fixture.js`, and the additional Manual Demo cases in `test/server.test.js`.

## Source and tests

| Files | Responsibility |
|---|---|
| `simulation/incident.js`, `resource.js`, `allocation.js`, `reallocation.js` | Models, original Haversine and priority dispatch, assignment links, reusable cost functions. |
| `simulation/response-time.js`, `simulation/dispatch-plan.js`, `simulation/simulation.js` | Travel and release estimates, candidate forecasting, clock, lifecycle and strategy dispatch. |
| `simulation/scenarios.js`, `simulation/experiments.js` | Seeded scenarios, benchmark replay, metrics and CSV output. |
| `simulation/aging.js`, `simulation/aging-experiments.js`, `simulation/test-aging.js` | Validated aging settings, scheduling weights and safeguards; separate matched comparison and extended metrics; aging regressions. |
| `simulation/starvation-demo.js`, `simulation/test-starvation-demo.js` | Presentation scenarios, three configurations, event stepping, engine-derived explanations/comparison and regressions. |
| `server.js`, `dashboard.html`, `dashboard.js`, `dashboard.css`, `dispatch-map.js` | HTTP API, console, map, event log, chart and downloads. |
| `vendor/leaflet/` | Local Leaflet 1.6 distribution with license information. |
| `simulation/test-*.js`, `test/*.test.js` | Three preserved scripts plus engine, benchmark, HTTP and dashboard rendering tests. |

## Limitations and future work

- Aging **mitigates starvation risk; it does not eliminate starvation or guarantee a maximum waiting time**. With an overloaded or unavailable fleet, the non-critical cap and critical protection can still leave lower-priority calls waiting indefinitely. Diversion limits protect already assigned incidents, not the time until they receive an assignment, and may delay newer critical calls.
- Critical delay protection is a per-switch forecast check, not a bound on cumulative or actual clinical delay. Finite forecast caps, future arrivals, outages and subsequent allocations can change outcomes. The default factor and safeguards are experimental and have not been clinically calibrated.
- The single-speed Haversine model omits roads, traffic, hospital destinations and distinct treatment and transport legs. A road-network model and calibrated service durations would improve geographic fidelity.
- A fleet outage during active service pauses treatment in the model. Patient transfer and backup crews would require separate states and rules.
- The one-change heuristic can miss beneficial multi-unit swaps. The finite observation window censors long waits, and the synthetic sampling limits generalisation.
- The prototype holds one run per server process in memory. On restart, the run is reset. The Node server listens on localhost by default and is intended for local demonstrations.
- The automated checks exercise dashboard output and map updates through test doubles. Browser visuals and live OpenStreetMap tile loading require a browser and network access.

Map reference and public tile usage policy are available from [Leaflet](https://leafletjs.com/reference-1.9.4.html) and the [OpenStreetMap Foundation](https://operations.osmfoundation.org/policies/tiles/).

-------------------------------------------------

### Sensitivity analysis, ablation study & research analytics

`simulation/sensitivity-experiments.js` (`npm run experiment:sensitivity`) runs:

1. **One-factor-at-a-time sensitivity sweeps** starting from the safeguarded V2 defaults (`agingEnabled: true, safeguards: true, factor: 0.1, switchingPenalty: 5, maxDisplacements: 2, maxCriticalDelayIncrease: 2, nonCriticalWeightCap: 9, priorityWeights: (10,5,3,1)`):
   - `agingFactor`: `0, 0.05, 0.1, 0.2, 0.5`
   - `switchingPenalty`: `0, 5, 10, 15, 20`
   - `maxDisplacements`: `1, 2, 3, 4` (`unlimited` is excluded because `agingOptions` enforces integer `0..100` without modifying model validation)
   - `maxCriticalDelayIncrease`: `0, 1, 2, 3, 5`
   - `nonCriticalWeightCap`: `6, 7, 8, 9`
   - `priorityWeights`: `(10,5,3,1), (10,6,4,2), (10,4,2,1), (10,7,4,1)` (weighted delay is always scored with fixed reference weights `(10,5,3,1)`)
   - Deduplicating the 6 shared default references across 27 sweep entries produces **22 unique configurations × 4 scenarios × 30 seeds = 2,640 executed runs** and **108 summary rows**.
2. **Paired three-way ablation** (`original`, `aging_only` with `safeguards: false`, and `aging_safeguards`) across seeds `1001–1030` (**360 paired runs**, **12 summary rows**), matching `aging-comparison-runs.csv` on the shared `original` and `aging_safeguards` variants while adding 120 new `aging_only` runs.
3. **Held-out validation** on unused seeds `2001–2030` (**240 runs**, **8 summary rows**) comparing the safeguarded default against the top single-factor training candidate (`agingFactor = 0`).

**Key empirical trade-offs (seeds 1001–1030, 90-minute horizon):**
- **Ablation (`high` demand):** `aging_only` doubles voluntary reallocations (`3.23 → 6.43`), drops critical coverage from `119/119` to `114/119`, and worsens critical response (`19.30 → 23.05 min`). Adding safeguards (`aging_safeguards`) improves critical response (`15.70 min`) and reduces fixed-weight delay (`4,894.00 → 4,796.31`), yet still leaves 2 critical calls unreached (`117/119`) and reaches fewer total calls (`289/840` vs `302/840`).
- **Efficiency vs fairness (`agingFactor` in `high` demand):** raising `α` from `0` to `0.5` increases low-priority reach (`0/192 → 15/192`) while monotonically worsening fixed-weight delay (`4,749.90 → 4,899.85`) and mean reached response (`26.18 → 28.31 min`).
- **Held-out validation (seeds 2001–2030):** `agingFactor = 0` did not uniformly retain its training-set advantage (`+1.20%` mean weighted-delay reduction on `1001–1030`), performing slightly worse in `normal` (`393.25` vs `393.18`) and `breakdown` (`468.23` vs `464.67`) and reducing high-demand low-priority reach (`2/203` vs `5/203`). Single-factor sweeps do not capture multi-parameter interactions.

The separate **Research Analytics** page (`/analytics.html`) loads these precomputed CSVs and manifest read-only via `/api/analytics` and `/api/analytics/download/<file>` without blocking live simulations.

## Research Roadmap and Future Work

### Phase 1 — Seventh Semester (2026)

- [x] Dynamic Cost-Based Reallocation (V1)
- [x] Haversine-based distance and response-time estimation
- [x] Active service protection
- [x] Synthetic incident generation using seeded LCG
- [x] Four experimental scenarios
- [x] 480 benchmark simulation runs
- [x] Manual and automatic simulation modes
- [x] Explainable mathematical decision calculations
- [ ] Dynamic V2 — Aging-based starvation mitigation
- [ ] Critical-priority safeguards
- [ ] Comparative evaluation of Dynamic V1 and V2
- [ ] Sensitivity analysis of aging factor, switching penalty and priority weights
- [ ] Dedicated research analytics dashboard

### Phase 2 — Eighth Semester (2027)

#### 1. Near-Arrival Protection

Prevent voluntary reallocation when an ambulance is close to reaching its assigned patient.

The proposed protection threshold is initially 2 minutes of remaining travel time.

An ambulance becomes ineligible for voluntary reallocation when its estimated remaining travel time is less than or equal to the threshold.

The threshold will be evaluated through sensitivity analysis.

#### 2. Equal-Priority Protection

Introduce an additional minimum cost-improvement requirement when reallocating an ambulance between incidents of equal medical priority.

Proposed initial improvement threshold: 15 weighted minutes, beyond the existing switching penalty.

This mechanism aims to reduce unnecessary assignment disruptions. Its effectiveness and potential redundancy with the existing switching penalty must be experimentally evaluated.

#### 3. Waiting-Time Protection

Investigate additional safeguards for incidents experiencing excessive waiting times or repeated ambulance diversions.

Evaluate whether aging alone provides sufficient protection or whether explicit waiting-time constraints are necessary.

#### 4. Dynamic V3 — Constraint-Aware Dynamic Cost-Based Reallocation

Extend the aging-enabled Dynamic V2 algorithm by incorporating additional operational constraints:

- Active service protection.
- Near-arrival protection.
- Equal-priority protection.
- Waiting-time protection.
- Critical-priority safeguards.

The objective is to investigate the balance between response efficiency, fairness and assignment stability.

#### 5. Road-Network-Based Routing

Investigate replacing the Haversine-based straight-line travel approximation with OSRM and OpenStreetMap road-network routing.

Evaluate road-based distances and estimated travel times against the existing mathematical approximation.

#### 6. Real-World Data Validation

Explore access to anonymised emergency response datasets, particularly from Assam's emergency ambulance services.

Use available data to calibrate incident arrival patterns, geographical distributions and service durations.

This feature depends on data availability and appropriate permissions.

#### 7. Assamese Voice-Based Emergency Reporting

Develop a prototype emergency reporting pipeline using:

- Assamese automatic speech recognition.
- Large language models for structured incident information extraction.
- Location identification and geocoding.
- LangGraph-based workflow orchestration.
- Human verification before dispatch recommendations.

Integrate verified incident information with the existing resource coordination engine.

### Planned Algorithm Evolution

| Version | Approach |
|---|---|
| Dynamic V1 | Weighted-delay minimisation with switching penalty and active service protection |
| Dynamic V2 | Dynamic V1 with aging-based starvation mitigation |
| Dynamic V3 | Dynamic V2 with additional operational constraints |

### Future Experimental Evaluation

Compare algorithm versions using identical experimental inputs and evaluate:

- Total weighted delay using fixed reference weights.
- Average response time.
- Critical incident response time.
- Maximum observed waiting time.
- Unreached incidents by priority.
- Reallocation frequency.
- Assignment stability.
- Resource utilisation.

Conduct sensitivity analysis for:

- Priority weights.
- Switching penalty.
- Aging factor.
- Near-arrival protection threshold.
- Equal-priority cost-improvement threshold.

### Extended Research Objective

Investigate whether dynamic emergency resource coordination can reduce weighted response delays while maintaining fairness, critical incident responsiveness and assignment stability under changing operational conditions.

All proposed parameters are experimental assumptions and require validation. The system remains a research simulation prototype and is not intended for direct clinical deployment.

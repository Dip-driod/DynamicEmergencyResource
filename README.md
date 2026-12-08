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
```

The last command changes the number of seeds per scenario from 30 to 50. The experiment command prints the summaries and regenerates both CSVs under `results/`. Dashboard downloads always use the default 30-seed benchmark. The `PORT` environment variable changes the default port.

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

Equal-priority calls can still justify a diversion: distance to the new call alone is not the objective. The decision compares the weighted responses of all pending and en-route calls under both plans, including where other ambulances will be released. There is no priority aging or maximum-wait guarantee. Repeated critical arrivals can repeatedly displace an older critical call; under sustained demand, this creates a starvation risk even though the finite demonstration may eventually dispatch that call when conditions change.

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

## Source and tests

| Files | Responsibility |
|---|---|
| `simulation/incident.js`, `resource.js`, `allocation.js`, `reallocation.js` | Models, original Haversine and priority dispatch, assignment links, reusable cost functions. |
| `simulation/response-time.js`, `simulation/dispatch-plan.js`, `simulation/simulation.js` | Travel and release estimates, candidate forecasting, clock, lifecycle and strategy dispatch. |
| `simulation/scenarios.js`, `simulation/experiments.js` | Seeded scenarios, benchmark replay, metrics and CSV output. |
| `server.js`, `dashboard.html`, `dashboard.js`, `dashboard.css`, `dispatch-map.js` | HTTP API, console, map, event log, chart and downloads. |
| `vendor/leaflet/` | Local Leaflet 1.6 distribution with license information. |
| `simulation/test-*.js`, `test/*.test.js` | Three preserved scripts plus engine, benchmark, HTTP and dashboard rendering tests. |

## Limitations and future work

- The single-speed Haversine model omits roads, traffic, hospital destinations and distinct treatment and transport legs. A road-network model and calibrated service durations would improve geographic fidelity.
- A fleet outage during active service pauses treatment in the model. Patient transfer and backup crews would require separate states and rules.
- The one-change heuristic can miss beneficial multi-unit swaps. The finite observation window censors long waits, and the synthetic sampling limits generalisation.
- The prototype holds one run per server process in memory. On restart, the run is reset. The Node server listens on localhost by default and is intended for local demonstrations.
- The automated checks exercise dashboard output and map updates through test doubles. Browser visuals and live OpenStreetMap tile loading require a browser and network access.

Map reference and public tile usage policy are available from [Leaflet](https://leafletjs.com/reference-1.9.4.html) and the [OpenStreetMap Foundation](https://operations.osmfoundation.org/policies/tiles/).

# Activity planning in the ZB202 twin

The AI page keeps live policy trials separate from prospective meetings. The operating schedule comes from the current strategy packet. Once the AHU is off the default card examines the next run. During operation select Activity plan. The Original tab retains the full-duration expert calculation described below. A local archive opened with `study=1` stays in its own view.

## Input contract

- Accept a connected live site outside playback. Drop a plan when its recommendation is absent, out of date, contradictory or future dated. Use the configured site freshness limit of 25 minutes. Mark inferred run hours in the UI.
- Offer half-hour starts that allow at least 30 minutes before shutdown. Limit duration to 30, 45 or 60 minutes and the **total** group to 1–10 people. An overlap warning tells users to include booked participants. Never add the occupancy forecast or calendar headcount to the specified total.
- The next opening alone can use the strategy service's restart estimate. The bridge caps its off-period computation at 80 hours. Beyond that horizon the planner does not use this value.
- Other start times need a current, good-quality issued forecast. Interpolate the time-stamped forecast and available upper band at arrival. Do not extrapolate beyond the last supported timestamp or 24 hours. The upper edge of the 80% interval is a sensitivity case. It gives no probability of meeting the CO₂ target over time.
- Local changes never create a booking or change site equipment. A high or unavailable particulate reading warrants independent verification. A CO₂ result cannot resolve other environmental constraints.

## Computation

The search in `robust-dispatch.js` applies one airflow sequence to three effective mixing volumes at 190, 235 and 280 m³. Airflow starts from the baseline, changes on 10-minute boundaries and observes the configured minimum ventilation and rate limits. The grid ranks total outdoor air under the site target and limit separately. The spare-seat row enforces the target with one more person. Check that row's arrival threshold against the larger group.

For a known group and flow, each one-minute map is affine in the starting concentration. At minute i the concentration is `gain[i] * C0 + offset[i]`. Gain starts at one and is multiplied by `exp(-0.06 Q / V)` each minute for Q in L/s and V in m³. The zero-start solution gives the offset. Intersect all upper bounds on C0 across minutes, including arrival, and volumes. Round down once. A result below assumed outdoor CO₂ is flagged in the CSV and not offered as an attainable setpoint. Sensitivity checks change only C0 and replay exactly the selected airflow sequence.

The capacity count uses fixed airflow and constant attendance. The exact concentration is monotone, so both endpoints bound the complete interval. Check the project airflow floor as well. This is a scenario limit within the 1–10 person range, not a certified occupancy rating.

## Verification and transfer

Run `node --test tests/meeting-plan.test.mjs tests/review-policy-forecast.test.mjs tests/review-policy-energy.test.mjs`. The tests include an independent forward equation and a one-ppm rejection check. The same suite checks source separation and loss of the live connection.

Start `node scripts/review-local.mjs --built --candidate` after `npm run build`. Test the live and meeting tabs, the last eligible time, a spare seat, the assistant summary and a CSV export. The site timezone is Hong Kong. CSV timestamps are UTC. Each row records concentration at that instant and outdoor airflow over the following minute. The last point has no outgoing flow.

The assistant formats the selected calculation locally. Downloads exclude booking titles. Current device checks can open the existing browser-local diagnostic cases. There is no order synchronisation or control write. Confirm actual airflow, independent environmental measurements and electricity use before reporting achieved comfort or energy savings.

## Integrated local review

Run `npm run review:activity` or use `start-activity-review.cmd` on Windows. The production build runs locally at [the original twin](http://127.0.0.1:5210/twin.html?bridgePort=8802&demo=0&lang=zh&bim=1&plan=1#ai). The `plan=1` parameter selects Activity plan in the AI panel. Remove this parameter and the fragment for normal home entry. The UI and journal run locally. Live data requires internet access to the existing ZB202 bridge.

The review monitor denies operational writes and arbitrary socket messages. Only the explicit activity preview enables assistant messages, and only when the remote bridge advertises both model and tool capability. Buttons, recognized meeting requests and follow-ups use local calculations. Other typed questions may reach the deployed assistant with its limited recent-question context. The revised DeepSeek tool schema accepts an argument-free activity intent. The browser parses attendance, duration, start and consent. The deployed service will use the new prompt only after a separate release.

## Review steps

1. Ask the home assistant “8人60分钟，可提前15分钟预读”. Follow with “改成9人” or “还有别的时间吗？”. Compare the proposed HKT time with the linked activity panel. A live refresh can change the forecast between the two calculations.
2. Try Together and then allow 15 or 30 minutes of pre-reading. The start is the in-room arrival. A split shortens the occupied period and assumes the remainder is done before arrival. The joint plan prefers the longest feasible shared period, then less nominal air and less actuator movement. If the target cannot be met, the panel shows the closest attempt.
3. Compare times to screen the other eligible half-hour starts. Each must fit the requested full duration before shutdown and avoid known calendar overlaps. Options must pass the CO₂ and air tests. Sorting prefers shared time, then the forecast comfort band, lower air volume, larger CO₂ margin and proximity. Only the first three matches are shown. No calendar write occurs.
4. Under Controls, compare fixed, proportional feedback, site optimization (DP or bisection) and predictive control. They reuse the project algorithms at the requested occupancy. An unavailable site optimizer is omitted. The site solver uses a linear damper reference, and the 45-minute DP charges only five minutes for its last block. Predictive control carries the higher supported initial state through the physical decay model. Inspect each method's references and stress results.
5. Under Checks, compare single-variable sweeps with the combined counterexample. Open an original BIM sensor, the decay study, or the CO₂ investigation. The leave-one-out check uses trusted current readings. Future concentrations use the forecast or AHU restart estimate.
6. Save for review stores a scenario on this browser, partitioned by the bridge. After the event, open the panel to compare complete measured windows with corresponding simulated means. The journal uses up to 12 hours of 10-minute observations and can request up to 48 hours of 20-minute room history. Gaps, partial windows and unconfirmed timing or airflow prevent a matched result. The last five minutes of a 45-minute event will not be covered by ten-minute bins. Export a CSV before removing records. The journal holds at most 24 plans.

## Engineering limits

Three effective mixing volumes and three realized flow factors are crossed with distinct available arrival estimates. The occupied air budget equals fixed baseline flow times original duration. Tests count target and minimum-air compliance for held commands. Scenario counts do not give calibrated probabilities. The controls comparison separately flags ramp and budget violations. Replaying fixed commands under uncertainty omits closed-loop corrections.

The thermal check samples the issued site temperature and humidity forecasts every occupied minute. A changed group's thermal response is unknown. Cooling electricity is a sensitivity at the observed outdoor state and forecast arrival conditions when a valid COP is available. It excludes fans, other rooms, relocated activity and unoccupied intervals. Independent PM verification, airflow feedback and electricity measurements are necessary for wider performance claims.

## Regression

Run `npm run test:ui`, `npm run test:strategy`, `npm run check:i18n`, `npm run check:twin-build` after building, and `npm run test:resilience`. With the local activity preview running, `npm run test:bridge -- --activity` checks the expected live fields through the read-only monitor. API classifier tests use a test double.

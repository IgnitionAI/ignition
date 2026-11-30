# Circuit Racing

Driving/race V2 add boundary collisions and immobilization rescue. The bundled imitation checkpoints were trained afresh against these rules (learning V2). Old checkpoints are rejected instead of silently relabelled. The Q V3 comparison and all 200 evaluations are available in the linked report. Older checkpoints and results remain historical.

Run `pnpm --filter demo-car-circuit dev` from the workspace root, then open the displayed local URL. Run tests from the root with `pnpm exec vitest run packages/demo-car-circuit/test` (the Vite root is `src`).

The first racing slice provides two imported Kenney Car Kit vehicles (CC0), Alpine Park, a following camera and deterministic arcade driving at 60 simulation ticks per second. Accelerate with arrows/WASD/ZQSD, brake with Down/S, steer with Left/Right or A/Q/D. Escape, losing focus and changing vehicle pause the session. Both vehicles share identical physics.

Asset license and provenance are in `src/public/models/`. The versioned nine-action driving contract is in `src/racing/driving.ts`. The legacy constant-speed environment and its evaluation tests remain available; its checkpoints are not compatible with the racing contract.

Course mode adds a three-second countdown, three laps through 20 ordered checkpoints, standings and results. Up to four cars use a shared decision batch and physics clock. Ordered gates reject skipped checkpoints; brief cuts between gates are penalized rather than physically forbidden. Off-road excursions cost two seconds. Remaining within one metre for five seconds, on or off the road, rescues the vehicle to its last validated checkpoint and adds five seconds. Moving off-road does not trigger a rescue. Continuous rails at seven metres from the centreline contain the shared 1.2-metre collision radius, removing outward impact speed. Car contacts separate their collision bodies and reduce speed. A race stops at five simulated minutes or when all drivers finish. Equal times are ordered by stable driver ID.

The observation mode explicitly uses four **rule-based reference controllers**, not learned policies. The Train mode now creates a real imitation MLP, aggregates trajectories on Alpine Park, and switches from solo to frozen reference traffic after eight rounds. A new run uses 16 rounds of 4,096 examples and three Adam epochs per round (learning rate 0.003, batch size 128, two 32-unit tanh layers, nine-way softmax). The seed fixes initialization and sampling; the 20-element observation contains driving state, track anticipation and up to three opponents.

Stop completes the current gradient update then stops collection. Resume uses the loaded driver's seed and weights; loading recreates the optimizer, so this is a weights resume rather than an exact optimizer-state continuation. New driver discards the current unsaved network. Save stores real weights, contracts and reports in this browser's local garage. Reload refuses incompatible contracts or malformed weights.

Evaluation reconstructs a separate frozen network and checks both circuits, solo and with three rule-based traffic vehicles, using scenario seeds 101/307/509. Success means three laps, no rescue and no more than ten penalty seconds. Results remain attached to the evaluated weights; resumed training clears old reports.

`src/public/drivers/` contains all three scheduled training seeds and their complete reports, including failures. Aggregate measured success is 33/36 (9/12, 12/12 and 12/12 for seeds 11, 29 and 47); no checkpoint was selected by test-track performance. The three failures are seed 11 on the held-out circuit without traffic. These imitation drivers are imperfect and often make contact in traffic. The pre-run protocol and source hashes are retained in `src/public/drivers/protocol.json`; the former checkpoints are archived in `src/public/reports/imitation-v1/`. Run `pnpm exec tsx --tsconfig scripts/tsconfig.racing.json scripts/train-racing.mts` at the root to reproduce native training/evaluation (requires the installed TFJS Node addon).

Course now opens a garage for two to four learned competitors. Select a local saved checkpoint or any of the three supplied trained networks, choose each vehicle independently, and start the AI race. The camera selector follows each driver's own speed, lap and penalty metrics. Results identify each checkpoint. Each race owns separately loaded frozen networks and disposes them on session changes. Missing bundled files are reported without hiding available local drivers; no rule-based substitute is used.

Race V2 browser proof: new checkpoints 29 and 11 completed three laps in 103.27 s and 115.40 s, with zero penalties and rescues. The lap counter remains visible in narrow desktop windows and the result list separates checkpoint identity from finish time. The public integration test verifies completion with unchanged weights. In the garage, choose Play against AI to drive with one to three learned opponents. Choose your vehicle independently; arrows/WASD/ZQSD use the same nine-action physics as the networks. Opening garage controls pauses the race. The HUD adds position, laps, penalties and a live map; the camera remains on the player.

Current player verification: shared-clock acceleration/braking and frozen-opponent tests pass; Playwright on CPU WebGL exercises garage → keyboard → results → new race. A **GPU-browser** run completing all three human laps remains **NON VÉRIFIÉE**; see `HUMAN-RACE.md`. Do not treat the Playwright frozen-policy finish as that human recipe.

The frozen racing evaluation protocol names Alpine Park for training, Harbour for held-out testing, and seeds 101/307/509 before learned checkpoint selection. The original constant-speed evaluation has its separate version.


## DQN and Double DQN on the racing contract

The method selector creates imitation, DQN or Double DQN drivers. Q-learning uses the same twenty observations, nine actions and arcade physics, with one decision every six ticks in training, evaluation and races. Q checkpoints use ReLU hidden layers and linear outputs; imitation retains tanh and softmax. The checkpoint algorithm and protocol identify the architecture and decision cadence, and all three methods can share a learned race.

`racing-q-learning-v3` fixes 20,000 training decisions, five training seeds, and twenty frozen full-race evaluations per checkpoint (five evaluation seeds × both tracks × solo/traffic). Training starts at varied positions on Alpine Park, uses10,000 solo decisions then10,000 with frozen reference traffic, preserves off-road recovery and uses progress rewards; evaluation uses the full standing-start race. Resume recreates optimizer, replay and exploration from the loaded weights, rather than restoring exact training state.

Native V3 results: DQN 42/100 successes (61 completed), Double DQN 33/100 (77 completed). Success rates across five training seeds ranged 0–85% and 0–80%; population standard deviations 38.0 and 33.0 percentage points. Double DQN finished more races but met the predeclared penalty/rescue criterion less often. Raw failures, all final checkpoints, timing, versions and source hashes are in `src/public/reports/racing-q-v3/` and its rendered report. Native and browser CPU runs use different numeric backends and need not produce identical trained weights or scores.

V1 remains a historical archive: it stopped recoverable off-road excursions and trained solo only. V2 corrected that curriculum but still used race V1 without barrier collisions and with off-road-duration rescue. Neither archive validates the corrected race rules.

Reproduce with `pnpm exec tsx --tsconfig scripts/tsconfig.racing.json scripts/compare-racing-q.mts`, then `node scripts/report-racing-q.mjs`. The source aliases match the demo's Vite aliases; the repository's existing package ESM export points at an unbuilt file, so the runner does not rely on that package export. The runner refuses to overwrite an existing protocol file. Preserve or move the existing `.scratch/circuit-racing/q-comparison-v3` directory before a fresh run.

Browser CPU V3 verification: a newly trained Double DQN seed 11 checkpoint (`driver-11-1788717838571`) survived save → page reload → load and completed all twenty evaluations, with 15/20 successes. The evaluated copy was saved as `driver-11-1788718008363`. Old race-V1/Q-V2 checkpoints are explicitly rejected as incompatible. This checks the browser workflow independently of the native benchmark. The mixed browser race also completed: Double DQN checkpoint `driver-11-1788718008363` finished in 222.15 s and supplied imitation 29 in 240.77 s. Both finished three laps; this remains an AI-only race, not the outstanding human acceptance test.

The training interface guides users through Train → Test → Save → Race with one primary action at each step. Technical configuration and individual evaluation results stay in expandable details. The 3D view is explicitly labelled as a session snapshot, not continuous racing. Saving carries the exact checkpoint into the garage; switching to player mode preserves that opponent.

Interactive races now use **ghost mode** (`circuit-race-v2-ghost-v1`): cars cannot push or slow each other; rail collisions, off-road penalties and rescue still apply. This includes AI races and player opponents. Existing checkpoints can race in this mode, while their recorded training/evaluation scores remain explicitly labelled as contact-mode results. The default training/evaluation simulation keeps its original contact rules so those protocols are not silently changed.


## RL 3: same frozen policy, training circuit vs unseen circuit

`generalisation.html` (on the website: `/demos/car-circuit/generalisation.html`, FR/EN) compares one frozen DQN policy per seed on the two circuits of `circuit-evaluation-v1` (`src/evaluation.ts`, unchanged): training circuit 10/4/2, unseen test circuit 6/6/2, starts 0/16/32, 1,500 steps, 3 laps.

The budget, network, hyperparameters and seeds (11, 29, 47) are declared in `rl3-generalisation-experiment.json`, committed before the runs. Training uses the training circuit only; the evaluated policy is the network at the end of the budget, with no checkpoint selection. Evaluation runs in a new process on the saved weights; their sha256 is checked before and after, and against the training process.

Raw logs live in `src/public/rl3-generalisation/` (not under `evidence/`): `seed-<n>/train-episodes.jsonl` (one line per training episode), `seed-<n>/eval-episodes.jsonl` (one line per evaluation episode: seed, policy, circuit, start, endReason, laps, transitions), the raw `evaluateCircuit` reports, per-step car positions (`trajectories.json`), both checkpoints, `summary.json`, and `manifest.json` with the sha256 of every file. The page recomputes every number from the JSONL logs and shows no comparison if a log is missing or the protocol or policy differs.

Reproduce from the repository root (about 35 minutes with three seeds in parallel on 8 CPU cores, tfjs CPU backend):

```
pnpm install --frozen-lockfile
pnpm --filter demo-car-circuit rl3:train --seed 11   # likewise 29 and 47
pnpm --filter demo-car-circuit rl3:eval
pnpm --filter demo-car-circuit rl3:manifest
pnpm exec vitest run packages/demo-car-circuit/test/rl3-generalisation.test.ts
```

Native and browser CPU backends may produce different trained weights; the published numbers are those of the committed logs.

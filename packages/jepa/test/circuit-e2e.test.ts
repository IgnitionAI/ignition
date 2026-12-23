import { describe, it, expect } from 'vitest';
import { CircuitEnv } from '../../demo-car-circuit/src/circuit-env.js';
import { JepaAgent, validateJepaArchitecture } from '../src/index.js';
import { JepaMpcPlanner, serializeJepaBundle, deserializeJepaBundle } from '../src/runtime/index.js';

/**
 * Simple noisy steering teacher used only during Phase 1 offline data collection
 * so the buffer contains both on-track driving trajectories and off-track hazards.
 */
function makeExplorationPolicy(seed: number) {
  let state = seed >>> 0;
  const rng = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  return (obs: number[]) => {
    // 35% random exploration to cover deviations & off-track hazards
    if (rng() < 0.35) {
      return Math.floor(rng() * 3);
    }
    const lateral = obs[0];
    const headingErr = obs[1];
    const signal = headingErr * 2.0 + lateral * 0.8;
    if (signal > 0.08) return 2; // steer_right
    if (signal < -0.08) return 0; // steer_left
    return 1; // straight
  };
}

describe('Ignition JEPA — CircuitEnv End-to-End', () => {
  it('auto-configures, validates, trains offline, exports JepaBundle, and drives CircuitEnv via latent MPC', () => {
    const env = new CircuitEnv(10, 4, 2, { maxSteps: 400, targetLaps: 2 });

    const agent = JepaAgent.fromEnv(
      env,
      {
        latentDim: 16,
        encoderHiddenDims: [32, 32],
        predictorHiddenDims: [32],
        horizon: 8,
        numCandidates: 36,
        cemIterations: 2,
        hazardWeight: 15,
        seed: 42,
      },
      {
        jepaLr: 4e-3,
        headLr: 6e-3,
        batchSize: 32,
        trainHorizon: 5,
        rewardScale: 5.0,
        seed: 42,
      },
    );

    try {
      // 1. Validate generated architecture
      const report = validateJepaArchitecture(agent.topology, { env, runDryRun: true, seed: 42 });
      expect(report.valid).toBe(true);

      // 2. Phase 1: Offline trajectory collection (mix of random + noisy teacher)
      const randomTransitions = agent.trainer.collectOffline(env, {
        episodes: 20,
        maxStepsPerEpisode: 120,
        actionStickyProb: 0.7,
        seed: 101,
      });
      const guidedTransitions = agent.trainer.collectOffline(env, {
        episodes: 20,
        maxStepsPerEpisode: 200,
        policy: makeExplorationPolicy(202),
        seed: 202,
      });
      expect(randomTransitions + guidedTransitions).toBeGreaterThan(500);

      // 3. Pre-train JEPA world model + stop-gradient energy heads
      const history = agent.trainer.trainOffline(160);
      const earlyPred =
        history.slice(0, 10).reduce((a, m) => a + m.predLoss, 0) / 10;
      const latePred =
        history.slice(-10).reduce((a, m) => a + m.predLoss, 0) / 10;
      const finalLatentStd = history[history.length - 1].latentStd;

      // Prediction loss improves and representation does not collapse
      expect(latePred).toBeLessThan(earlyPred);
      expect(finalLatentStd).toBeGreaterThan(0.15);

      // 4. Export lightweight JepaBundle & run standalone zero-dependency MPC planner
      const bundleJson = serializeJepaBundle(agent.exportBundle({ env: 'CircuitEnv' }));
      const bundle = deserializeJepaBundle(bundleJson);
      const planner = new JepaMpcPlanner(bundle, { seed: 42 });

      // 5. Evaluate pure latent MPC driving on CircuitEnv
      env.reset();
      let totalReward = 0;
      let totalPlanMs = 0;
      let steps = 0;

      while (!env.done() && steps < 400) {
        const res = planner.plan(env.observe());
        totalPlanMs += res.latencyMs;
        env.step(res.action);
        totalReward += env.reward();
        steps++;
      }

      const avgPlanMs = totalPlanMs / Math.max(1, steps);

      // Car drives meaningfully forward on the circuit by anticipation & runs in < 10ms/frame
      expect(steps).toBeGreaterThan(60);
      expect(totalReward).toBeGreaterThan(50);
      expect(avgPlanMs).toBeLessThan(10);
    } finally {
      agent.dispose();
    }
  }, 60_000);
});

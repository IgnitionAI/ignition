import { describe, expect, it } from 'vitest';
import { JEPA_SKILL_SEEDS, runAllJepaSkillSeeds } from './skill-jepa';

describe('ignition-jepa runnable example (real @ignitionai/jepa + /runtime)', () => {
  it('validates, trains, quantizes (Float16/Int8), and plans across 3 declared seeds without retraining', () => {
    const results = runAllJepaSkillSeeds();
    expect(results).toHaveLength(JEPA_SKILL_SEEDS.length);

    for (const res of results) {
      expect(res.encoderMode).toBe('structured');
      expect(res.valid).toBe(true);
      expect(res.dryRunRan).toBe(true);
      expect(res.tensorLeakCount).toBe(0);
      expect(Number.isFinite(res.finalPredLoss)).toBe(true);
      expect(res.finalLatentStd).toBeGreaterThan(0);

      // Binary quantization shrinks bundle size strictly: JSON > Float16 > Int8
      expect(res.jsonBytes).toBeGreaterThan(res.float16Bytes);
      expect(res.float16Bytes).toBeGreaterThan(res.int8Bytes);

      // Float16 latent parity remains tight
      expect(res.maxLatentDiffF16).toBeLessThan(0.05);

      // Valid discrete actions & finite energies from zero-dep planner
      expect(res.f16Action).toBeGreaterThanOrEqual(0);
      expect(res.f16Action).toBeLessThan(5);
      expect(res.int8Action).toBeGreaterThanOrEqual(0);
      expect(res.int8Action).toBeLessThan(5);
      expect(Number.isFinite(res.f16LatencyMs)).toBe(true);

      // Runtime hazardWeight change runs cleanly without retraining
      expect(res.relaxedHazardAction).toBeGreaterThanOrEqual(0);
      expect(res.relaxedHazardAction).toBeLessThan(5);
      expect(res.strictHazardAction).toBeGreaterThanOrEqual(0);
      expect(res.strictHazardAction).toBeLessThan(5);
      expect(Number.isFinite(res.relaxedHazardEnergy)).toBe(true);
      expect(Number.isFinite(res.strictHazardEnergy)).toBe(true);
      // With strictly positive hazard_prob from sigmoid, raising hazardWeight from 0 to 50 strictly raises energy
      expect(res.strictHazardEnergy).toBeGreaterThan(res.relaxedHazardEnergy);
    }
  }, 30_000);
});

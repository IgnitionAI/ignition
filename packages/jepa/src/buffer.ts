import type { Experience } from '@ignitionai/core';

export interface SequenceSample {
  /** Observations o_t .. o_{t+H} (length = horizon + 1) */
  observations: number[][];
  /** Actions a_t .. a_{t+H-1} (length = horizon) */
  actions: (number | number[])[];
  /** Rewards r_t .. r_{t+H-1} (length = horizon) */
  rewards: number[];
  /** Terminated flags at each step (length = horizon) */
  terminated: boolean[];
  /** Mask (1 while still within the same episode, 0 after a terminal step) */
  mask: number[];
}

interface StoredEpisode {
  transitions: Experience[];
}

/**
 * Episode-aware replay buffer that samples contiguous multi-step sequences
 * (o_t, a_t, ..., o_{t+H}) without crossing episode boundaries, plus single-step
 * transitions with optional hazard oversampling for energy/hazard head training.
 */
export class SequenceReplayBuffer {
  private episodes: StoredEpisode[] = [];
  private currentEpisode: Experience[] = [];
  private totalTransitions = 0;
  private readonly maxTransitions: number;
  private readonly random: () => number;

  constructor(maxTransitions = 50_000, seed?: number) {
    this.maxTransitions = maxTransitions;
    if (seed !== undefined) {
      let state = seed >>> 0;
      this.random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      };
    } else {
      this.random = Math.random;
    }
  }

  add(exp: Experience): void {
    this.currentEpisode.push(exp);
    this.totalTransitions++;

    if (exp.terminated || exp.truncated) {
      this.flushCurrentEpisode();
    }
    this.enforceCapacity();
  }

  addEpisode(transitions: Experience[]): void {
    if (transitions.length === 0) return;
    this.flushCurrentEpisode();
    this.episodes.push({ transitions: [...transitions] });
    this.totalTransitions += transitions.length;
    this.enforceCapacity();
  }

  flushCurrentEpisode(): void {
    if (this.currentEpisode.length > 0) {
      this.episodes.push({ transitions: this.currentEpisode });
      this.currentEpisode = [];
    }
  }

  size(): number {
    return this.totalTransitions;
  }

  episodeCount(): number {
    return this.episodes.length + (this.currentEpisode.length > 0 ? 1 : 0);
  }

  private getAllEpisodes(): StoredEpisode[] {
    if (this.currentEpisode.length === 0) return this.episodes;
    return [...this.episodes, { transitions: this.currentEpisode }];
  }

  private enforceCapacity(): void {
    while (this.totalTransitions > this.maxTransitions && this.episodes.length > 1) {
      const removed = this.episodes.shift()!;
      this.totalTransitions -= removed.transitions.length;
    }
  }

  /**
   * Samples `batchSize` contiguous sequences of length `horizon` from stored episodes.
   * If an episode terminates before `horizon` steps, remaining steps are padded with the
   * last observation and marked with `mask[k] = 0`.
   */
  sampleSequences(batchSize: number, horizon: number): SequenceSample[] {
    const all = this.getAllEpisodes().filter((ep) => ep.transitions.length >= 1);
    if (all.length === 0) {
      throw new Error('[SequenceReplayBuffer] Cannot sample sequences from an empty buffer.');
    }

    const samples: SequenceSample[] = [];
    for (let b = 0; b < batchSize; b++) {
      const ep = all[Math.floor(this.random() * all.length)];
      const len = ep.transitions.length;
      // Prefer start indices that have enough remaining steps when possible
      const maxStart = len > horizon ? len - horizon : Math.max(0, len - 1);
      const start = Math.floor(this.random() * (maxStart + 1));

      const observations: number[][] = [ep.transitions[start].state];
      const actions: (number | number[])[] = [];
      const rewards: number[] = [];
      const terminated: boolean[] = [];
      const mask: number[] = [];

      let ended = false;
      for (let k = 0; k < horizon; k++) {
        const idx = start + k;
        if (!ended && idx < len) {
          const tr = ep.transitions[idx];
          observations.push(tr.nextState);
          actions.push(tr.action);
          rewards.push(tr.reward);
          terminated.push(tr.terminated);
          mask.push(1);
          if (tr.terminated || tr.truncated) {
            ended = true;
          }
        } else {
          // Pad beyond episode end; masked out of loss
          observations.push(observations[observations.length - 1]);
          actions.push(actions[actions.length - 1] ?? 0);
          rewards.push(0);
          terminated.push(false);
          mask.push(0);
        }
      }

      samples.push({ observations, actions, rewards, terminated, mask });
    }
    return samples;
  }

  /**
   * Samples single transitions for cost/hazard head training, optionally oversampling
   * terminal hazard transitions (terminated && reward < 0) so rare failures are well-learned.
   */
  sampleTransitions(batchSize: number, hazardOversampleRatio = 0.2): Experience[] {
    const all = this.getAllEpisodes();
    const flat: Experience[] = [];
    const hazards: Experience[] = [];

    for (const ep of all) {
      for (const tr of ep.transitions) {
        flat.push(tr);
        if (tr.terminated && tr.reward < 0) {
          hazards.push(tr);
        }
      }
    }
    if (flat.length === 0) {
      throw new Error('[SequenceReplayBuffer] Cannot sample transitions from an empty buffer.');
    }

    const result: Experience[] = [];
    const numHazards =
      hazards.length > 0 ? Math.min(Math.floor(batchSize * hazardOversampleRatio), batchSize) : 0;

    for (let i = 0; i < numHazards; i++) {
      result.push(hazards[Math.floor(this.random() * hazards.length)]);
    }
    while (result.length < batchSize) {
      result.push(flat[Math.floor(this.random() * flat.length)]);
    }
    return result;
  }
}

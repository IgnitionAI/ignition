import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeQuantizedJepaBundle } from '@ignitionai/jepa/runtime';
import { trainCityJepaPilot } from '../src/jepa/city-jepa-pilot.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
try {
  const req = createRequire(resolve(__dirname, '../../backend-tfjs/package.json'));
  req('@tensorflow/tfjs-node');
} catch {
  console.warn('[pretrain-city-jepa] @tensorflow/tfjs-node not available, falling back to default TF.js backend.');
}
const outPath = resolve(__dirname, '../public/models/city-jepa.f16.jepa');

async function main() {
  const t0 = performance.now();
  console.log('[pretrain-city-jepa] Starting native tfjs-node training (120 episodes, 1500 updates)...');

  const result = await trainCityJepaPilot({
    episodes: 120,
    maxStepsPerEpisode: 65,
    trainSteps: 1500,
    batchSize: 32,
    seed: 42,
    onProgress: (p) => {
      if (p.phase === 'training' && (p.step % 250 === 0 || p.step === p.totalSteps)) {
        console.log(
          `  step ${p.step}/${p.totalSteps} | pred=${p.metrics?.predLoss.toFixed(4)} | cost=${p.metrics?.costLoss.toFixed(4)} | hazard=${p.metrics?.hazardLoss.toFixed(4)} | std=${p.metrics?.latentStd.toFixed(3)}`,
        );
      }
    },
  });

  const f16Bytes = encodeQuantizedJepaBundle(result.bundle, 'float16');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, f16Bytes);

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `[pretrain-city-jepa] Done in ${elapsedSec}s | JSON ${(result.bundleBytes / 1024).toFixed(1)} KB -> Float16 ${(f16Bytes.byteLength / 1024).toFixed(1)} KB | saved to ${outPath}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

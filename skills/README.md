# IgnitionRL agent skills

Ten Agent Skills (`SKILL.md`) so a code agent can use `@ignitionai/*` **0.2.0** without extra context: create an env, train, build JEPA world models, split train/infer, evaluate, export.

Success is measured only with numbers you actually ran: CartPole training, evaluation on several seeds, ONNX export. Do not claim convergence without those measurements.

## Skills

| Skill | One sentence | Path |
|---|---|---|
| ignition-quickstart | Install the three packages, run the CartPole docs Quickstart, stop the loop, and pick the next skill. | `skills/ignition-quickstart/` |
| ignition-create-env | Implement a `TrainingEnv` the runner can wrap. | `skills/ignition-create-env/` |
| ignition-train | Start and bound a DQN / PPO / Q-table loop with public `train()` / `step()` / `stop()`. | `skills/ignition-train/` |
| ignition-train-infer-split | Separate learning ticks from greedy `infer()` / `inferStep()` without mixing modes. | `skills/ignition-train-infer-split/` |
| ignition-reward-shaping | Change `reward()` (and related signals) without hiding the true task. | `skills/ignition-reward-shaping/` |
| ignition-debug-training | Inspect `lastError`, step counts, and loop lifecycle when learning looks stuck. | `skills/ignition-debug-training/` |
| ignition-evaluate | Report returns across at least three declared seeds; no invented thresholds. | `skills/ignition-evaluate/` |
| ignition-export-onnx | Export a trained TF.js policy to ONNX using the published backend API. | `skills/ignition-export-onnx/` |
| ignition-save-load | Persist and restore agent weights and runner-facing state. | `skills/ignition-save-load/` |
| ignition-jepa | Build, validate, train, quantize (Float16/Int8), and deploy latent world models + MPC planners (and ONNX export) with `@ignitionai/jepa`. | `skills/ignition-jepa/` |

Start at **ignition-quickstart**. Copy any other skill folder you need.

## Conventions

- Location: `skills/ignition-<name>/SKILL.md`.
- Frontmatter: `name` equals the folder name; `description` says what the skill does and when to use it (max 1024 characters). Body in English, max 500 lines; extra detail in `references/`.
- API: `@ignitionai/*` **0.2.0** only. Cite each signature as `file:line`.
- Runnable example: `skills/ignition-<name>/examples/*.ts` plus matching `*.test.ts`, executed by the root Vitest config with `@ignitionai/*` aliases. Tests call the real framework (no mocks) and stay under 60 s CPU.
- Declare budget and seeds (at least three) before running. Paste raw results, including failures. Never weaken an existing test.

## How to install a skill

### 1. One command (any project, no clone)

Use the standard Agent Skills CLI to install directly from GitHub into Claude Code, Codex, Cursor, Windsurf, Antigravity, GitHub Copilot, and other compatible agents:

```bash
npx skills add IgnitionAI/ignition
```

You can also browse the machine-readable index at [`https://ignitionai.dev/llms.txt`](https://ignitionai.dev/llms.txt).

### 2. Built-in installer (from a cloned repo, zero dependencies)

```bash
pnpm run skills:list                                        # list all 10 skills
pnpm run skills:install                                     # → .claude/skills/
pnpm run skills:install -- --target agents                  # → .agents/skills/
pnpm run skills:install -- --target cursor                  # → .cursor/skills/
pnpm run skills:install -- --target all                     # → .claude, .agents, .cursor
pnpm run skills:install -- --global                         # → ~/.claude/skills/
pnpm run skills:install -- --only ignition-quickstart,ignition-train
pnpm run skills:install -- --dry-run --target all           # preview only
```

### 3. Manual copy

Copy a skill directory into the project's Agent Skills folder, keeping the folder name (this includes `examples/` and `references/`):

```text
cp -R skills/ignition-quickstart .claude/skills/ignition-quickstart
```

The file the agent reads is `.claude/skills/ignition-quickstart/SKILL.md`. Repeat for any other skill directory you need. This matches how this repository already stores project skills under `.claude/skills/`.

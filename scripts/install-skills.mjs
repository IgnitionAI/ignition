#!/usr/bin/env node
/**
 * Zero-dependency installer for IgnitionAI Agent Skills.
 *
 * Usage:
 *   node scripts/install-skills.mjs --list
 *   node scripts/install-skills.mjs                      # → .claude/skills/
 *   node scripts/install-skills.mjs --target agents      # → .agents/skills/
 *   node scripts/install-skills.mjs --target cursor      # → .cursor/skills/
 *   node scripts/install-skills.mjs --target all         # → all three
 *   node scripts/install-skills.mjs --global             # → ~/.claude/skills/
 *   node scripts/install-skills.mjs --dest ./my-skills
 *   node scripts/install-skills.mjs --only ignition-quickstart,ignition-train
 *   node scripts/install-skills.mjs --dry-run
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SKILLS_ROOT = resolve(SCRIPT_DIR, '..', 'skills');

const TARGET_SUBDIRS = {
  claude: join('.claude', 'skills'),
  agents: join('.agents', 'skills'),
  cursor: join('.cursor', 'skills'),
};

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { name: '', description: '' };
  const yaml = match[1];
  const name = yaml.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const descriptionRaw = yaml.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const description = descriptionRaw.replace(/^['"]|['"]$/g, '');
  return { name, description };
}

/**
 * Discover all `ignition-*` skill folders containing a `SKILL.md` file.
 */
export function discoverSkills(skillsRoot = DEFAULT_SKILLS_ROOT) {
  if (!existsSync(skillsRoot)) {
    throw new Error(`Skills directory not found: ${skillsRoot}`);
  }
  return readdirSync(skillsRoot)
    .filter((entry) => entry.startsWith('ignition-'))
    .sort()
    .map((entry) => {
      const dir = join(skillsRoot, entry);
      const skillFile = join(dir, 'SKILL.md');
      if (!statSync(dir).isDirectory() || !existsSync(skillFile)) {
        return null;
      }
      const { name, description } = parseFrontmatter(readFileSync(skillFile, 'utf8'));
      return {
        name: name || entry,
        dirName: entry,
        description,
        path: dir,
      };
    })
    .filter(Boolean);
}

/**
 * Resolve destination directories from CLI options.
 */
export function resolveDestinations({
  target = 'claude',
  global = false,
  dest = null,
  cwd = process.cwd(),
  home = homedir(),
} = {}) {
  if (dest) {
    return [resolve(cwd, dest)];
  }
  const baseDir = global ? home : cwd;
  if (target === 'all') {
    return Object.values(TARGET_SUBDIRS).map((subdir) => join(baseDir, subdir));
  }
  const subdir = TARGET_SUBDIRS[target];
  if (!subdir) {
    throw new Error(
      `Invalid target "${target}". Valid targets: ${Object.keys(TARGET_SUBDIRS).join(', ')}, all`,
    );
  }
  return [join(baseDir, subdir)];
}

/**
 * Copy selected skills as complete units into destination directories.
 */
export function installSkills({
  skillsRoot = DEFAULT_SKILLS_ROOT,
  destinations,
  only = null,
  dryRun = false,
} = {}) {
  const allSkills = discoverSkills(skillsRoot);
  if (allSkills.length === 0) {
    throw new Error(`No skills found in ${skillsRoot}`);
  }

  let selected = allSkills;
  if (only && only.length > 0) {
    const requested = [...new Set(only.map((name) => name.trim()).filter(Boolean))];
    const byName = new Map(allSkills.map((skill) => [skill.name, skill]));
    const missing = requested.filter((name) => !byName.has(name));
    if (missing.length > 0) {
      throw new Error(
        `Unknown skill(s): ${missing.join(', ')}. Valid skills: ${allSkills.map((s) => s.name).join(', ')}`,
      );
    }
    selected = requested.map((name) => byName.get(name));
  }

  const targetDirs = destinations && destinations.length > 0
    ? destinations
    : resolveDestinations();

  const actions = [];
  for (const destDir of targetDirs) {
    if (!dryRun) {
      mkdirSync(destDir, { recursive: true });
    }
    for (const skill of selected) {
      const targetPath = join(destDir, skill.dirName);
      actions.push({
        skill: skill.name,
        source: skill.path,
        destination: targetPath,
      });
      if (!dryRun) {
        rmSync(targetPath, { recursive: true, force: true });
        cpSync(skill.path, targetPath, { recursive: true });
      }
    }
  }

  return { selected, destinations: targetDirs, actions, dryRun };
}

/**
 * Parse CLI arguments.
 */
export function parseArgs(argv) {
  const opts = {
    list: false,
    target: 'claude',
    global: false,
    dest: null,
    only: null,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--global' || arg === '-g') {
      opts.global = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--target') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --target');
      opts.target = value;
    } else if (arg.startsWith('--target=')) {
      opts.target = arg.slice('--target='.length);
    } else if (arg === '--dest') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --dest');
      opts.dest = value;
    } else if (arg.startsWith('--dest=')) {
      opts.dest = arg.slice('--dest='.length);
    } else if (arg === '--only') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --only');
      opts.only = value.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--only=')) {
      opts.only = arg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`IgnitionAI Agent Skills installer

Usage:
  node scripts/install-skills.mjs [options]

Options:
  --list               List all available IgnitionAI skills and exit
  --target <name>      Target agent folder: claude (default), agents, cursor, all
  -g, --global         Install into your home directory instead of current directory
  --dest <path>        Explicit destination directory (overrides --target/--global)
  --only <a,b>         Comma-separated list of skill names to install
  --dry-run            Print planned copies without writing files
  -h, --help           Show this help message

Examples:
  pnpm run skills:list
  pnpm run skills:install
  pnpm run skills:install -- --target agents
  pnpm run skills:install -- --target all
  pnpm run skills:install -- --global --target claude
  pnpm run skills:install -- --only ignition-quickstart,ignition-train
  pnpm run skills:install -- --dry-run --target all`);
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
      return;
    }

    if (opts.list) {
      const skills = discoverSkills();
      for (const skill of skills) {
        console.log(`${skill.name} — ${skill.description}`);
      }
      return;
    }

    const destinations = resolveDestinations({
      target: opts.target,
      global: opts.global,
      dest: opts.dest,
    });

    const result = installSkills({
      destinations,
      only: opts.only,
      dryRun: opts.dryRun,
    });

    const prefix = result.dryRun ? '[dry-run] Would copy' : 'Copied';
    for (const action of result.actions) {
      console.log(`${prefix} ${action.skill} -> ${action.destination}`);
    }
    console.log(
      result.dryRun
        ? `\n[dry-run] ${result.selected.length} skill(s) planned across ${result.destinations.length} destination(s).`
        : `\nInstalled ${result.selected.length} skill(s) into ${result.destinations.length} destination(s).`,
    );
  } catch (err) {
    console.error(`install-skills: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

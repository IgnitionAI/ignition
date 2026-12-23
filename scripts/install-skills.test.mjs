import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverSkills,
  installSkills,
  parseArgs,
  resolveDestinations,
} from './install-skills.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ignition-skills-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('install-skills CLI', () => {
  it('discovers all 10 ignition-* skills with non-empty descriptions', () => {
    const skills = discoverSkills();
    expect(skills).toHaveLength(10);
    for (const skill of skills) {
      expect(skill.name).toMatch(/^ignition-/);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(existsSync(join(skill.path, 'SKILL.md'))).toBe(true);
    }
  });

  it('installs all 10 skills as complete units including examples/ and references/', () => {
    const dest = makeTempDir();
    const result = installSkills({ destinations: [dest] });

    expect(result.selected).toHaveLength(10);
    expect(result.actions).toHaveLength(10);

    for (const skill of result.selected) {
      const targetDir = join(dest, skill.dirName);
      expect(existsSync(join(targetDir, 'SKILL.md'))).toBe(true);
      if (existsSync(join(skill.path, 'examples'))) {
        expect(existsSync(join(targetDir, 'examples'))).toBe(true);
      }
      if (existsSync(join(skill.path, 'references'))) {
        expect(existsSync(join(targetDir, 'references'))).toBe(true);
      }
    }
  });

  it('copies only the skills requested via --only', () => {
    const dest = makeTempDir();
    const opts = parseArgs(['--only', 'ignition-quickstart,ignition-train', '--dest', dest]);
    const result = installSkills({
      destinations: resolveDestinations({ dest: opts.dest }),
      only: opts.only,
    });

    expect(result.selected.map((s) => s.name)).toEqual([
      'ignition-quickstart',
      'ignition-train',
    ]);
    expect(readdirSync(dest).sort()).toEqual([
      'ignition-quickstart',
      'ignition-train',
    ]);
  });

  it('throws a clear error listing valid names when --only includes an unknown skill', () => {
    const dest = makeTempDir();
    expect(() =>
      installSkills({
        destinations: [dest],
        only: ['ignition-quickstart', 'nonexistent-skill'],
      }),
    ).toThrow(/nonexistent-skill[\s\S]*ignition-quickstart[\s\S]*ignition-train/);
  });

  it('does not write anything when dryRun is enabled', () => {
    const base = makeTempDir();
    const dest = join(base, 'should-not-exist');
    const result = installSkills({ destinations: [dest], dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.actions).toHaveLength(10);
    expect(existsSync(dest)).toBe(false);
  });

  it('reinstalls idempotently over an existing skill directory', () => {
    const dest = makeTempDir();
    const staleDir = join(dest, 'ignition-quickstart');
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, 'STALE.txt'), 'old');

    installSkills({ destinations: [dest], only: ['ignition-quickstart'] });

    expect(existsSync(join(staleDir, 'SKILL.md'))).toBe(true);
    expect(existsSync(join(staleDir, 'STALE.txt'))).toBe(false);
  });

  it('resolves claude, agents, cursor, and all targets for local and global installs', () => {
    expect(resolveDestinations({ target: 'claude', cwd: '/proj', home: '/home/u' })).toEqual([
      '/proj/.claude/skills',
    ]);
    expect(resolveDestinations({ target: 'agents', cwd: '/proj', home: '/home/u' })).toEqual([
      '/proj/.agents/skills',
    ]);
    expect(resolveDestinations({ target: 'cursor', cwd: '/proj', home: '/home/u' })).toEqual([
      '/proj/.cursor/skills',
    ]);
    expect(resolveDestinations({ target: 'all', global: true, cwd: '/proj', home: '/home/u' })).toEqual([
      '/home/u/.claude/skills',
      '/home/u/.agents/skills',
      '/home/u/.cursor/skills',
    ]);
  });
});

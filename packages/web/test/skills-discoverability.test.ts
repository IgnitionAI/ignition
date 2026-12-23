import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skills as enSkills } from '../messages/en/skills';
import { skills as frSkills } from '../messages/fr/skills';

const webRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(webRoot, '../..');
const skillsRoot = resolve(repoRoot, 'skills');

function diskSkillNames(): string[] {
  return readdirSync(skillsRoot)
    .filter((entry) => entry.startsWith('ignition-'))
    .filter((entry) => {
      const dir = resolve(skillsRoot, entry);
      return statSync(dir).isDirectory() && existsSync(resolve(dir, 'SKILL.md'));
    })
    .sort();
}

describe('skills discoverability across repo and web', () => {
  const expectedSkills = diskSkillNames();

  it('finds all published skills on disk', () => {
    expect(expectedSkills).toHaveLength(10);
  });

  it('exposes every skill and install command in packages/web/public/llms.txt', () => {
    const llmsPath = resolve(webRoot, 'public/llms.txt');
    expect(existsSync(llmsPath)).toBe(true);
    const content = readFileSync(llmsPath, 'utf8');
    expect(content).toContain('npx skills add IgnitionAI/ignition');
    for (const skill of expectedSkills) {
      expect(content).toContain(skill);
    }
  });

  it('lists every skill in both EN and FR docs pages', () => {
    for (const locale of ['en', 'fr']) {
      const docPath = resolve(webRoot, `content/${locale}/skills.mdx`);
      expect(existsSync(docPath)).toBe(true);
      const content = readFileSync(docPath, 'utf8');
      expect(content).toContain('npx skills add IgnitionAI/ignition');
      expect(content).toContain('/llms.txt');
      for (const skill of expectedSkills) {
        expect(content).toContain(skill);
      }
    }
  });

  it('keeps EN and FR landing page skill cards aligned with disk', () => {
    expect(enSkills.items.map((item) => item.id).sort()).toEqual(expectedSkills);
    expect(frSkills.items.map((item) => item.id).sort()).toEqual(expectedSkills);
  });

  it('mentions one-command install and skills index in root README.md', () => {
    const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain('npx skills add IgnitionAI/ignition');
    expect(readme).toContain('skills/README.md');
  });

  it('places AgentSkills before QuickStart on the landing page', () => {
    const pageContent = readFileSync(
      resolve(webRoot, 'app/[locale]/(default)/page.tsx'),
      'utf8',
    );
    const agentSkillsIdx = pageContent.indexOf('<AgentSkills');
    const quickStartIdx = pageContent.indexOf('<QuickStart');
    expect(agentSkillsIdx).toBeGreaterThan(-1);
    expect(quickStartIdx).toBeGreaterThan(-1);
    expect(agentSkillsIdx).toBeLessThan(quickStartIdx);
  });

  it('references the showcase video and poster inside AgentSkills', () => {
    const component = readFileSync(
      resolve(webRoot, 'components/agent-skills.tsx'),
      'utf8',
    );
    expect(component).toContain('/videos/ignition-skills-showcase.mp4');
    expect(component).toContain('/images/skills-showcase-poster.png');
  });

  it('ships non-empty showcase video and poster assets', () => {
    const videoPath = resolve(webRoot, 'public/videos/ignition-skills-showcase.mp4');
    const posterPath = resolve(webRoot, 'public/images/skills-showcase-poster.png');
    expect(existsSync(videoPath)).toBe(true);
    expect(statSync(videoPath).size).toBeGreaterThan(0);
    expect(existsSync(posterPath)).toBe(true);
    expect(statSync(posterPath).size).toBeGreaterThan(0);
  });
});

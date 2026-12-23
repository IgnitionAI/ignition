import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const skillDir = dirname(fileURLToPath(import.meta.url));

function parseFrontmatter(markdown: string): { name: string; description: string; body: string } {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    throw new Error('SKILL.md is missing YAML frontmatter');
  }
  const frontmatter = match[1];
  const body = match[2];
  const name = frontmatter.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const descriptionBlock = frontmatter.match(/^description:\s*(?:\|>-?|>-?|)?\s*([\s\S]*?)(?=^[a-zA-Z0-9_-]+:|\s*$)/m);
  const description = (descriptionBlock?.[1] ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s{2,}/, '').trim())
    .filter((line, index, lines) => !(index === lines.length - 1 && line.length === 0))
    .join(' ')
    .trim();
  if (!name) {
    throw new Error('frontmatter is missing name');
  }
  return { name, description, body };
}

describe('ignition-jepa skill artifacts', () => {
  it('has valid Agent Skill frontmatter and size limits', () => {
    const markdown = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    const { name, description, body } = parseFrontmatter(markdown);
    expect(name).toBe('ignition-jepa');
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(body.split(/\r?\n/).length).toBeLessThanOrEqual(500);
  });

  it('links to references/api.md which exists and cites real source files', () => {
    const apiRef = readFileSync(join(skillDir, 'references/api.md'), 'utf8');
    expect(apiRef).toContain('packages/jepa/src/index.ts');
    expect(apiRef).toContain('packages/jepa/src/runtime/index.ts');
    expect(apiRef).toContain('packages/backend-onnx/src/jepa-exporter.ts');
    expect(apiRef).toContain('packages/backend-onnx/src/agents/onnx-jepa-agent.ts');
    expect(apiRef).toContain('packages/core/src/types.ts');
  });
});

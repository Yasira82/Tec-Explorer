// @vitest-environment node
/**
 * One Node.js version, read from one place (owner, 20 Dec 2026).
 *
 * `package.json` `engines.node` is the version the app runs on: Vercel takes it over the project
 * setting ("Due to engines … Node.js Version 22.x will be used instead"). Every workflow that sets up
 * Node must test and build on that same major, or CI checks a runtime production never uses. The
 * template said `22.x` while ci.yml, e2e.yml and fleet-drift.yml still set up Node 20 (GPT review on
 * Tec-Fundx #56).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const workflowsDir = join(root, '.github', 'workflows');

const engineMajor = (): string => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { engines?: { node?: string } };
  const range = pkg.engines?.node ?? '';
  const m = /^(\d+)\.x$/.exec(range.trim());
  expect(m, `engines.node must be "<major>.x", got "${range}"`).not.toBeNull();
  return m?.[1] ?? '';
};

/** Every `node-version:` value in every workflow, as "file: value". */
const workflowNodeVersions = (): Array<{ file: string; value: string }> => {
  if (!existsSync(workflowsDir)) return [];
  const out: Array<{ file: string; value: string }> = [];
  for (const file of readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f))) {
    const src = readFileSync(join(workflowsDir, file), 'utf8');
    for (const m of src.matchAll(/^\s*node-version:\s*['"]?([^'"\s#]+)['"]?/gm)) {
      out.push({ file, value: m[1] ?? '' });
    }
  }
  return out;
};

describe('Node.js version contract', () => {
  it('engines.node names one major', () => {
    expect(engineMajor()).toMatch(/^\d+$/);
  });

  it('no workflow reads the version from anywhere but a plain node-version', () => {
    // A node-version-file or a matrix would need its own check; none exists today.
    const offenders: string[] = [];
    if (existsSync(workflowsDir)) {
      for (const file of readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f))) {
        const src = readFileSync(join(workflowsDir, file), 'utf8');
        if (/node-version-file:|node-version:\s*\$\{\{/.test(src)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('at least one workflow sets node-version (else the check below passes on nothing)', () => {
    expect(workflowNodeVersions().length).toBeGreaterThan(0);
  });

  it('every workflow sets up the same major as engines.node', () => {
    const major = engineMajor();
    const mismatched = workflowNodeVersions()
      .filter(({ value }) => value.split('.')[0] !== major)
      .map(({ file, value }) => `${file}: node-version ${value} (engines ${major}.x)`);
    expect(mismatched).toEqual([]);
  });
});

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { needs?: string; permissions?: Record<string, string> }>;
}

const source = readFileSync(join(import.meta.dir, '..', '.github', 'workflows', 'release.yml'), 'utf8');
const workflow = Bun.YAML.parse(source) as Workflow;

describe('.github/workflows/release.yml', () => {
  it('starts only when a version tag is pushed', () => {
    expect(workflow.on).toEqual({ push: { tags: ['v*'] } });
  });

  it('creates the release only after verification, with write access in that job alone', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.verify.permissions).toBeUndefined();
    expect(workflow.jobs.release.needs).toBe('verify');
    expect(workflow.jobs.release.permissions).toEqual({ contents: 'write' });
  });

  it('publishes to no package or image registry', () => {
    expect(source).not.toMatch(/npm publish|docker|ghcr\.io|packages: write/);
  });
});

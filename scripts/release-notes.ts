#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function releaseNotes(tag: string, packageVersion: string, changelog: string): string {
  if (tag !== `v${packageVersion}`) {
    throw new Error(`Tag ${tag} does not match package.json version ${packageVersion}; expected v${packageVersion}`);
  }
  const lines = changelog.split(/\r?\n/);
  const heading = lines.findIndex(
    (line) => line.startsWith(`## [${packageVersion}] - `) && /- \d{4}-\d{2}-\d{2}$/.test(line)
  );
  if (heading === -1) throw new Error(`CHANGELOG.md has no dated section for ${packageVersion}`);
  const following = lines.slice(heading + 1);
  const next = following.findIndex((line) => line.startsWith('## ['));
  const notes = (next === -1 ? following : following.slice(0, next)).join('\n').trim();
  if (!notes) throw new Error(`The CHANGELOG.md section for ${packageVersion} is empty`);
  return `${notes}\n`;
}

if (import.meta.main) {
  try {
    const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };
    const changelog = readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
    process.stdout.write(releaseNotes(process.argv[2] ?? '', version, changelog));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

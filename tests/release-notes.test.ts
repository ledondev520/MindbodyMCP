import { describe, expect, it } from 'bun:test';
import { releaseNotes } from '../scripts/release-notes.ts';

const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [3.0.0] - 2026-12-29\n\n### Added\n- New\n\n## [2.0.2] - 2025-09-10\n- Old\n';

describe('releaseNotes', () => {
  it('returns only the section of the tagged version', () => {
    expect(releaseNotes('v3.0.0', '3.0.0', CHANGELOG)).toBe('### Added\n- New\n');
  });

  it('returns the last section up to the end of the file', () => {
    expect(releaseNotes('v2.0.2', '2.0.2', CHANGELOG)).toBe('- Old\n');
  });

  it('refuses a tag that differs from the package version', () => {
    expect(() => releaseNotes('v3.0.1', '3.0.0', CHANGELOG)).toThrow('does not match');
    expect(() => releaseNotes('', '3.0.0', CHANGELOG)).toThrow('does not match');
  });

  it('refuses a version with no section, an undated section or an empty one', () => {
    expect(() => releaseNotes('v3.1.0', '3.1.0', CHANGELOG)).toThrow('no dated section');
    expect(() => releaseNotes('v3.1.0', '3.1.0', '## [3.1.0]\n- New\n')).toThrow('no dated section');
    expect(() => releaseNotes('v3.1.0', '3.1.0', '## [3.1.0] - 2027-01-01\n\n## [3.0.0] - 2026-12-29\n')).toThrow('empty');
  });
});

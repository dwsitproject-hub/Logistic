import { describe, expect, it } from 'vitest';
import { resolveNodeLabel } from './nodeLabel';

describe('resolveNodeLabel', () => {
  it('uses KLIP_NODE_NAME when it is set, trimmed', () => {
    expect(resolveNodeLabel({ KLIP_NODE_NAME: ' klip-be-2 ' } as NodeJS.ProcessEnv, () => 'abc123')).toBe('klip-be-2');
  });

  it('falls back to the machine name (the container id in Docker)', () => {
    expect(resolveNodeLabel({} as NodeJS.ProcessEnv, () => 'abc123')).toBe('abc123');
    expect(resolveNodeLabel({ KLIP_NODE_NAME: '   ' } as NodeJS.ProcessEnv, () => 'abc123')).toBe('abc123');
  });

  it('never throws and never returns an empty label', () => {
    expect(resolveNodeLabel({} as NodeJS.ProcessEnv, () => '')).toBe('unknown');
    expect(
      resolveNodeLabel({} as NodeJS.ProcessEnv, () => {
        throw new Error('no hostname');
      }),
    ).toBe('unknown');
  });
});

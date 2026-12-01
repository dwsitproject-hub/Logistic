import { describe, expect, it } from 'vitest';
import { isBackendApiOnly } from './backendApiOnly';

describe('isBackendApiOnly', () => {
  it('is off unless asked, so a backend left alone serves what it always did', () => {
    expect(isBackendApiOnly({} as NodeJS.ProcessEnv)).toBe(false);
    expect(isBackendApiOnly({ BACKEND_API_ONLY: '' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isBackendApiOnly({ BACKEND_API_ONLY: 'false' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isBackendApiOnly({ BACKEND_API_ONLY: '0' } as NodeJS.ProcessEnv)).toBe(false);
  });

  it('is on for true, 1, yes, on, in any case', () => {
    for (const v of ['true', 'TRUE', '1', 'yes', 'on', ' True ']) {
      expect(isBackendApiOnly({ BACKEND_API_ONLY: v } as NodeJS.ProcessEnv), v).toBe(true);
    }
  });
});

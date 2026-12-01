import { describe, expect, it, vi } from 'vitest';
import { MIGRATION_LOCK_KEY, withMigrationLock } from './migrationLock';

function fakePool(tryAnswer: boolean) {
  const sql: string[] = [];
  const client = {
    query: vi.fn(async (text: string) => {
      sql.push(text);
      return { rows: text.includes('pg_try_advisory_lock') ? [{ ok: tryAnswer }] : [] };
    }),
    release: vi.fn(),
  };
  return { pool: { connect: vi.fn(async () => client) } as any, client, sql };
}

describe('withMigrationLock', () => {
  it('takes the lock, runs the work, gives the lock back and the connection', async () => {
    const { pool, client, sql } = fakePool(true);
    const work = vi.fn(async () => 'migrated');
    expect(await withMigrationLock(pool, work)).toBe('migrated');
    expect(sql).toEqual(['SELECT pg_try_advisory_lock($1) AS ok', 'SELECT pg_advisory_unlock($1)']);
    expect(client.query).toHaveBeenCalledWith('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_KEY]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('waits for another node that holds it, then runs', async () => {
    const { pool, sql } = fakePool(false);
    const info = vi.fn();
    await withMigrationLock(pool, async () => 1, { info });
    expect(sql).toContain('SELECT pg_advisory_lock($1)');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('waiting'));
  });

  it('releases even when the migration fails, and passes the failure on', async () => {
    const { pool, client, sql } = fakePool(true);
    await expect(
      withMigrationLock(pool, async () => {
        throw new Error('bad sql');
      }),
    ).rejects.toThrow('bad sql');
    expect(sql).toContain('SELECT pg_advisory_unlock($1)');
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

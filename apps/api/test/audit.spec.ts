import { Pool } from 'pg';
import { testPool } from './test-db';

describe('Phase 2 — audit-log framework', () => {
  let pool: Pool;
  let id: number;

  beforeAll(async () => {
    pool = testPool();
    const { rows } = await pool.query(
      `INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('BUSINESS', 'SYSTEM_JOB', 'TEST_EVENT', 'test') RETURNING id`,
    );
    id = rows[0].id;
  });
  afterAll(() => pool.end());

  it('blocks UPDATE, DELETE and TRUNCATE even for the table owner', async () => {
    await expect(pool.query(`UPDATE platform.audit_events SET action = 'X' WHERE id = $1`, [id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`DELETE FROM platform.audit_events WHERE id = $1`, [id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`TRUNCATE platform.audit_events`)).rejects.toThrow(/immutable/);
  });

  it('gives the application role INSERT and SELECT only', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE sgk_app_role');
      await client.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('SECURITY', 'PUBLIC', 'TEST_EVENT', 'test')`);
      await expect(client.query(`UPDATE platform.audit_events SET action = 'X' WHERE id = ${id}`)).rejects.toThrow(/permission denied/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('keeps security events distinguishable from business events (P2-8)', async () => {
    await expect(
      pool.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('OTHER', 'PUBLIC', 'X', 'test')`),
    ).rejects.toThrow(/invalid input value for enum/);
  });
});

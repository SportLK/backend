import { TestApp } from './support/app';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ensureTiDbSchema } = require('../src/database/scripts/init-tidb');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysql = require('mysql2/promise');

describe('TiDB schema script', () => {
  let t: TestApp;
  let conn: any;
  beforeAll(async () => {
    t = await TestApp.start();
    conn = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD });
  });
  afterAll(async () => { await conn.end(); await t.stop(); });

  it('can run again on a live database without losing a row', async () => {
    const user = await t.register('Still Here');
    const team = await t.team(await t.manager());
    await ensureTiDbSchema(conn, process.env.DB_NAME);
    expect((await t.api('get', '/users/me', user.token)).body.displayName).toBe('Still Here');
    expect((await t.api('get', `/teams/${team.id}`)).status).toBe(200);
  });

  it('adds the start time to a database made before it existed, keeping its tournaments', async () => {
    // Its own database: the other spec files are using the shared one.
    const old = 'sportlk_upgrade_test';
    const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD });
    try {
      await db.query(`DROP DATABASE IF EXISTS ${old}`);
      await ensureTiDbSchema(db, old);
      await db.query('ALTER TABLE tournaments DROP COLUMN start_time');
      await db.query("INSERT INTO users (id, full_name, email, password_hash) VALUES (1, 'Org', 'org@example.com', 'x')");
      await db.query("INSERT INTO tournaments (organizer_id, tournament_name, sport_type, start_date, end_date) VALUES (1, 'Old Cup', 'FUTSAL', '2026-01-01', '2026-01-02')");
      await ensureTiDbSchema(db, old);
      await ensureTiDbSchema(db, old);
      const [rows] = await db.query('SELECT tournament_name, start_time FROM tournaments');
      expect(rows).toEqual([{ tournament_name: 'Old Cup', start_time: null }]);
    } finally {
      await db.query(`DROP DATABASE IF EXISTS ${old}`);
      await db.end();
    }
  });

  it('matches the entities column for column', async () => {
    const { upQueries } = await t.db.driver.createSchemaBuilder().log();
    expect(upQueries.map((q) => q.query).filter((q) => /COLUMN|MODIFY|CHANGE|CREATE TABLE/.test(q))).toEqual([]);
  });

  it('enforces foreign keys and rolls a failed transaction back', async () => {
    const user = await t.register();
    await expect(t.db.transaction(async (tx) => {
      await tx.query("UPDATE users SET city = 'Changed' WHERE id = ?", [user.id]);
      await tx.query("INSERT INTO teams (manager_id, team_name, sport_type) VALUES (999999999, 'Ghost', 'FUTSAL')");
    })).rejects.toMatchObject({ driverError: { code: 'ER_NO_REFERENCED_ROW_2' } });
    const [row] = await t.db.query('SELECT city FROM users WHERE id = ?', [user.id]);
    expect(row.city).toBeNull();
  });
});

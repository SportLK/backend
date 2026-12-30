import * as mysql from 'mysql2/promise';
import { hash } from 'bcryptjs';
import { applyTestEnv, TEST_DB_NAME } from './env';

export default async function globalSetup(): Promise<void> {
  applyTestEnv();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ensureTiDbSchema } = require('../../src/database/scripts/init-tidb');
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  }).catch((error) => {
    throw new Error(
      `Cannot reach the test database (${error.code ?? error.message}). Start one with "npm run test:db:up".`,
    );
  });
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${TEST_DB_NAME}\``);
    await ensureTiDbSchema(conn, TEST_DB_NAME);
    // Seeded once here because spec files boot in parallel and would race to create the admin.
    await conn.query(
      `INSERT INTO users (email, password_hash, full_name, base_role, active_workspace) VALUES (?, ?, 'Test Admin', 'ADMIN', 'ADMIN')`,
      [process.env.ADMIN_EMAIL, await hash(process.env.ADMIN_PASSWORD!, 4)],
    );
  } finally {
    await conn.end();
  }
}

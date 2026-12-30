import { compare } from 'bcryptjs';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { TestApp } from './support/app';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ensureTiDbSchema } = require('../src/database/scripts/init-tidb');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysql = require('mysql2/promise');

const DB = 'sportlk_admin_cli_test';
const FIRST = { email: 'first@example.com', name: 'First Admin', password: 'Correct-Horse-77' };

/** Runs the command as a person would, with one answer per line. */
function run(action: string, answers: string[]): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/database/scripts/admin-account.js'), action], {
    env: { ...process.env, DB_NAME: DB },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  child.stdin.end(answers.map((answer) => `${answer}\n`).join(''));
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, output })));
}
const details = (email: string, password: string, repeat = password) => [email, 'Some Admin', password, repeat];

describe('admin account command', () => {
  let conn: any;
  const admins = async () => (await conn.query("SELECT email, password_hash FROM users WHERE base_role = 'ADMIN' ORDER BY id"))[0];

  beforeAll(async () => {
    conn = await mysql.createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    });
    await conn.query(`DROP DATABASE IF EXISTS ${DB}`);
    await ensureTiDbSchema(conn, DB);
  });
  afterAll(async () => {
    await conn.query(`DROP DATABASE IF EXISTS ${DB}`);
    await conn.end();
  });

  it('refuses weak, mismatched and incomplete input', async () => {
    const results = await Promise.all([
      run('create', details('a@example.com', 'short')),
      run('create', details('longname@example.com', 'my-longname-password')),
      run('create', details('a@example.com', FIRST.password, 'Something-Else-1')),
      run('create', details('not-an-email', FIRST.password)),
      run('create', ['a@example.com']),
      run('delete', []),
    ]);
    expect(results.map((r) => r.code)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(await admins()).toEqual([]);
  });

  it('creates the first admin with a bcrypt hash and never prints the password', async () => {
    const { code, output } = await run('create', [FIRST.email.toUpperCase(), FIRST.name, FIRST.password, FIRST.password]);
    expect(output).toContain(`Admin account created for ${FIRST.email}`);
    expect(code).toBe(0);
    expect(output).not.toContain(FIRST.password);
    const [admin] = await admins();
    expect(admin.email).toBe(FIRST.email);
    expect(admin.password_hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await compare(FIRST.password, admin.password_hash)).toBe(true);
  });

  it('adds another admin only for a signed-in admin, and never a duplicate', async () => {
    const refused = await run('create', [FIRST.email, 'wrong-password-1', ...details('second@example.com', FIRST.password)]);
    expect(refused).toMatchObject({ code: 1, output: expect.stringContaining('Email or password is incorrect') });
    const duplicate = await run('create', [FIRST.email, FIRST.password, ...details(FIRST.email, FIRST.password)]);
    expect(duplicate).toMatchObject({ code: 1, output: expect.stringContaining('already uses') });
    expect(await admins()).toHaveLength(1);
    // A name as short as "jo" appears in many good passwords, so it is not held against them.
    expect((await run('create', [FIRST.email, FIRST.password, ...details('jo@example.com', 'Major-Secret-42')])).code).toBe(0);
    expect((await run('create', [FIRST.email, FIRST.password, ...details('second@example.com', 'Another-Secret-42')])).code).toBe(0);
    expect((await admins()).map((a: any) => a.email)).toEqual([FIRST.email, 'jo@example.com', 'second@example.com']);
  });

  it('creates one admin when two first runs happen together', async () => {
    await conn.query('DELETE FROM users');
    const results = await Promise.all(['x@example.com', 'y@example.com'].map((email) => run('create', details(email, FIRST.password))));
    expect(results.map((r) => r.code).sort()).toEqual([0, 1]);
    expect(await admins()).toHaveLength(1);
  });

  it('replaces the password of an admin but not of a player', async () => {
    const [{ email }] = await admins();
    await conn.query("INSERT INTO users (email, password_hash, full_name) VALUES ('p@example.com', 'x', 'Player')");
    expect((await run('password', ['p@example.com', FIRST.password, FIRST.password])).code).toBe(1);
    expect((await run('password', [email, 'Replaced-Secret-9', 'Replaced-Secret-9'])).code).toBe(0);
    expect(await compare('Replaced-Secret-9', (await admins())[0].password_hash)).toBe(true);
  });
});

describe('admin access', () => {
  let t: TestApp;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());

  it('signs an admin in without returning any password data', async () => {
    const res = await t.api('post', '/auth/login').send({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user.roles).toContain('admin');
    expect(res.text).not.toMatch(/password|\$2[aby]\$/i);
    expect((await t.api('post', '/auth/login').send({ email: process.env.ADMIN_EMAIL, password: 'wrong-password' })).status).toBe(401);
  });

  it('does not create an admin from environment variables', async () => {
    const [row] = await t.db.query("SELECT COUNT(*) AS n FROM users WHERE email = 'env-admin@example.com'");
    expect(Number(row.n)).toBe(0);
    process.env.ADMIN_EMAIL = 'env-admin@example.com';
    const second = await TestApp.start();
    const [after] = await second.db.query("SELECT COUNT(*) AS n FROM users WHERE email = 'env-admin@example.com'");
    await second.stop();
    expect(Number(after.n)).toBe(0);
  });
});

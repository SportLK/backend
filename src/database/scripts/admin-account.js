/**
 * Creates an admin account, or replaces an admin's password. Everything is asked for on the
 * terminal, so no credential is stored in a file, an environment variable or the shell history.
 *   npm run admin:create
 *   npm run admin:password
 * It uses the DB_* settings of the API. Once an admin exists, only an admin can add another one.
 */
const { Writable } = require('node:stream');
const readline = require('node:readline');
const mysql = require('mysql2/promise');
const { compare, hash } = require('bcryptjs');
const { isEmail } = require('class-validator');
const { buildMysql2Config, createDbConnection } = require('./tidb-connection');

const MIN_PASSWORD = 12;
const LOCK = 'sportlk_admin_create';

function createPrompt(input = process.stdin, output = process.stdout) {
  let hidden = false;
  const echo = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) output.write(chunk, encoding);
      done();
    },
  });
  const rl = readline.createInterface({ input, output: echo, terminal: Boolean(input.isTTY), historySize: 0 });
  rl.on('SIGINT', () => {
    output.write('\nCancelled. Nothing was changed.\n');
    process.exit(130);
  });
  const lines = rl[Symbol.asyncIterator]();
  const read = async (label, secret) => {
    output.write(label);
    hidden = secret;
    const { value, done } = await lines.next();
    hidden = false;
    if (secret || !input.isTTY) output.write('\n');
    if (done) throw new Error('The input ended before every question was answered.');
    return value;
  };
  return {
    ask: async (label) => (await read(label, false)).trim(),
    askSecret: (label) => read(label, true),
    close: () => rl.close(),
  };
}

function passwordProblem(password, email) {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (Buffer.byteLength(password) > 72) return 'Use at most 72 bytes; bcrypt ignores the rest.';
  const name = email.split('@')[0];
  if (name.length >= 4 && password.toLowerCase().includes(name)) return 'The password must not contain the email name.';
  return null;
}

async function askEmail(prompt, label) {
  const email = (await prompt.ask(label)).toLowerCase();
  if (!isEmail(email) || email.length > 150) throw new Error('That is not a valid email address.');
  return email;
}

async function askNewPassword(prompt, email) {
  const password = await prompt.askSecret(`New password (at least ${MIN_PASSWORD} characters, not shown): `);
  const problem = passwordProblem(password, email);
  if (problem) throw new Error(problem);
  if ((await prompt.askSecret('Repeat the password: ')) !== password) throw new Error('The passwords do not match.');
  return hash(password, 12);
}

async function countAdmins(conn) {
  const [[row]] = await conn.query("SELECT COUNT(*) AS n FROM users WHERE base_role = 'ADMIN'");
  return Number(row.n);
}

async function requireExistingAdmin(conn, prompt) {
  console.log('An admin already exists. Sign in as an admin to add another one.');
  const email = await askEmail(prompt, 'Your admin email: ');
  const password = await prompt.askSecret('Your password (not shown): ');
  const [[admin]] = await conn.execute(
    "SELECT password_hash FROM users WHERE email = ? AND base_role = 'ADMIN' AND account_status = 'ACTIVE'",
    [email],
  );
  if (!admin || !(await compare(password, admin.password_hash))) throw new Error('Email or password is incorrect.');
}

async function createAdmin(conn, prompt) {
  const adminsBefore = await countAdmins(conn);
  if (adminsBefore > 0) await requireExistingAdmin(conn, prompt);

  const email = await askEmail(prompt, 'New admin email: ');
  const [[taken]] = await conn.execute('SELECT id FROM users WHERE email = ?', [email]);
  if (taken) throw new Error(`An account already uses ${email}.`);
  const name = await prompt.ask('Full name: ');
  if (name.length < 2 || name.length > 100) throw new Error('Enter a name of 2 to 100 characters.');
  const passwordHash = await askNewPassword(prompt, email);

  const [[lock]] = await conn.query('SELECT GET_LOCK(?, 5) AS ok', [LOCK]);
  if (Number(lock.ok) !== 1) throw new Error('Another run is creating an admin right now.');
  try {
    // Two first runs at the same moment must not both skip the sign-in above.
    if ((await countAdmins(conn)) !== adminsBefore) throw new Error('Another admin was just created. Run the command again.');
    await conn.execute(
      `INSERT INTO users (email, password_hash, full_name, base_role, active_workspace, account_status)
       VALUES (?, ?, ?, 'ADMIN', 'ADMIN', 'ACTIVE')`,
      [email, passwordHash, name],
    );
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new Error(`An account already uses ${email}.`);
    throw error;
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [LOCK]);
  }
  console.log(`Admin account created for ${email}.`);
}

async function changePassword(conn, prompt) {
  const email = await askEmail(prompt, 'Admin email: ');
  const [[admin]] = await conn.execute("SELECT id FROM users WHERE email = ? AND base_role = 'ADMIN'", [email]);
  if (!admin) throw new Error(`No admin account uses ${email}.`);
  const passwordHash = await askNewPassword(prompt, email);
  await conn.execute('UPDATE users SET password_hash = ?, refresh_token_hash = NULL WHERE id = ?', [passwordHash, admin.id]);
  console.log(`Password changed for ${email}. Its open session has ended.`);
}

async function main() {
  const action = { create: createAdmin, password: changePassword }[process.argv[2]];
  if (!action || process.argv.length > 3) {
    throw new Error('Use "npm run admin:create" or "npm run admin:password". Credentials are asked for, never passed as arguments.');
  }
  const config = buildMysql2Config('DB');
  const target = config.uri ? new URL(config.uri) : { hostname: config.host, pathname: `/${config.database}` };
  console.log(`Database: ${target.pathname.slice(1)} on ${target.hostname}`);
  const conn = await createDbConnection(mysql, 'DB');
  const prompt = createPrompt();
  try {
    await action(conn, prompt);
  } finally {
    prompt.close();
    await conn.end();
  }
}

main().catch((error) => {
  console.error(`Nothing was changed: ${error.message || error.code}`);
  process.exit(1);
});

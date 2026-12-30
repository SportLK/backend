/**
 * Gives the existing admin account (ADMIN_EMAIL) the password in ADMIN_PASSWORD and ends its
 * session. The API only uses ADMIN_PASSWORD when it first creates that account.
 *   npm run db:set-admin-password
 */
const mysql = require('mysql2/promise');
const { hash } = require('bcryptjs');
const { createDbConnection } = require('./tidb-connection');

async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (!email) throw new Error('Set ADMIN_EMAIL to the admin account.');
  if (password.length < 12) throw new Error('Set ADMIN_PASSWORD to a new password of at least 12 characters.');

  const conn = await createDbConnection(mysql, 'DB');
  try {
    const [result] = await conn.execute(
      "UPDATE users SET password_hash = ?, refresh_token_hash = NULL WHERE email = ? AND base_role = 'ADMIN'",
      [await hash(password, 12), email],
    );
    if (result.affectedRows !== 1) throw new Error(`No admin account uses ${email}.`);
    console.log(`Password changed for ${email}.`);
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('Password not changed:', err.message);
  process.exit(1);
});

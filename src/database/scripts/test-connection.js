const mysql = require('mysql2/promise');
const { buildMysql2Config, createDbConnection } = require('./tidb-connection');

async function main() {
  const cfg = buildMysql2Config('DB');
  const target = cfg.uri ? 'CONNECTION_URL' : `${cfg.host}:${cfg.port}/${cfg.database}`;
  console.log(`Testing database connection to ${target} (SSL: ${cfg.ssl ? 'enabled' : 'disabled'})...`);

  const conn = await createDbConnection(mysql, 'DB');
  try {
    const [[info]] = await conn.query('SELECT VERSION() AS version, DATABASE() AS currentDb, NOW() AS serverTime');
    const [tables] = await conn.query('SHOW TABLES');
    console.log('Connection succeeded!');
    console.log('Engine version:', info.version);
    console.log('Database:', info.currentDb);
    console.log('Server time:', info.serverTime);
    console.log('Tables found:', tables.length);
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('Database connection check failed:', err.code || err.message);
  process.exit(1);
});

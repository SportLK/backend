const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { buildMysql2Config, createDbConnection } = require('./tidb-connection');

function parseSqlStatements(sql) {
  const withoutLineComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  return withoutLineComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter(Boolean);
}

async function ensureTiDbSchema(conn, databaseName) {
  const safeDb = databaseName.replace(/`/g, '``');
  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${safeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
  );
  await conn.query(`USE \`${safeDb}\`;`);

  const schemaPath = path.resolve(__dirname, 'init-tidb-schema.sql');
  const rawSql = fs.readFileSync(schemaPath, 'utf8');
  const statements = parseSqlStatements(rawSql);

  for (const statement of statements) {
    await conn.query(statement);
  }

  // Upgrade path if running against an existing database that previously had venues.location_coordinates
  const [venueCols] = await conn.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'venues'`,
    [databaseName],
  );
  const colNames = new Set(venueCols.map((r) => r.COLUMN_NAME));
  const hadLat = colNames.has('latitude');
  const hadLng = colNames.has('longitude');
  if (!hadLat) {
    await conn.query(
      'ALTER TABLE venues ADD COLUMN latitude DECIMAL(10, 7) NOT NULL DEFAULT 0.0000000 AFTER venue_name',
    );
  }
  if (!hadLng) {
    await conn.query(
      'ALTER TABLE venues ADD COLUMN longitude DECIMAL(10, 7) NOT NULL DEFAULT 0.0000000 AFTER latitude',
    );
  }
  if (colNames.has('location_coordinates') && (!hadLat || !hadLng)) {
    await conn.query(
      'UPDATE venues SET latitude = ST_Y(location_coordinates), longitude = ST_X(location_coordinates) WHERE location_coordinates IS NOT NULL',
    );
  }

  const [tables] = await conn.query('SHOW TABLES;');
  return tables.map((row) => Object.values(row)[0]);
}

async function main() {
  const cfg = buildMysql2Config('DB');
  if (!cfg.uri && (!process.env.DB_HOST || !process.env.DB_USER)) {
    throw new Error(
      'Configure DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, and DB_NAME (or DATABASE_URL) in backend/.env first.',
    );
  }

  const databaseName =
    cfg.database ||
    (cfg.uri ? new URL(cfg.uri).pathname.replace(/^\//, '') : '') ||
    'sportlk_db';

  console.log(`Connecting to target database (${cfg.uri ? 'URI' : `${cfg.host}:${cfg.port}`})...`);
  const conn = await createDbConnection(mysql, 'DB', { database: undefined });

  try {
    const [[verRow]] = await conn.query('SELECT VERSION() AS version');
    console.log(`Connected! Engine version: ${verRow.version}`);

    const tables = await ensureTiDbSchema(conn, databaseName);
    console.log(`TiDB Cloud schema initialization complete for "${databaseName}".`);
    console.log(`Total tables (${tables.length}):`, tables.join(', '));
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('TiDB schema initialization failed:', err.code || err.message);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  });
}

module.exports = { ensureTiDbSchema, parseSqlStatements };

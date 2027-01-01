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

/** Indexes for the queries the apps run most. Adding one changes no data. */
const PERFORMANCE_INDEXES = [
  ['matches', 'idx_matches_status_start', 'match_status, scheduled_start_time'],
  ['matches', 'idx_matches_tournament_start', 'tournament_id, scheduled_start_time'],
  ['tournaments', 'idx_tournaments_status_created', 'tournament_status, created_at'],
  ['tournament_brackets', 'idx_brackets_tournament_round', 'tournament_id, round_number, match_sequence_in_round'],
  ['notifications', 'idx_notifications_recipient_created', 'recipient_id, created_at'],
  ['community_posts', 'idx_community_posts_status_created', 'status, created_at'],
  ['community_comments', 'idx_community_comments_post_created', 'post_id, created_at'],
  ['team_invitations', 'idx_team_invitations_user_status', 'invited_user_id, status'],
];

async function ensureIndexes(conn, databaseName) {
  const [rows] = await conn.query(
    'SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?',
    [databaseName],
  );
  const existing = new Set(rows.map((row) => `${row.t}.${row.i}`));
  for (const [table, name, columns] of PERFORMANCE_INDEXES) {
    if (!existing.has(`${table}.${name}`)) {
      await conn.query(`CREATE INDEX ${name} ON ${table} (${columns})`);
    }
  }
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

  const [startTime] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tournaments' AND COLUMN_NAME = 'start_time'`,
    [databaseName],
  );
  if (!startTime.length) await conn.query('ALTER TABLE tournaments ADD COLUMN start_time TIME NULL AFTER start_date');

  await ensureIndexes(conn, databaseName);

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

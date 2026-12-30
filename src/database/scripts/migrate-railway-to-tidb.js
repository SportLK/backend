const mysql = require('mysql2/promise');
const { buildMysql2Config, createDbConnection } = require('./tidb-connection');
const { assertDestructiveAllowed } = require('./destructive-guard');
const { ensureTiDbSchema } = require('./init-tidb');

// Parent tables first, then dependent child tables
const TABLE_MIGRATION_ORDER = [
  'users',
  'user_sports_interests',
  'role_applications',
  'posts',
  'post_comments',
  'post_likes',
  'post_reports',
  'teams',
  'team_members',
  'team_invitations',
  'venues',
  'venue_facilities',
  'team_challenges',
  'payments',
  'venue_bookings',
  'tournaments',
  'tournament_registrations',
  'matches',
  'tournament_brackets',
  'match_scores',
  'notifications',
  'tournament_reports',
  'team_reports',
  'communities',
  'community_posts',
  'community_comments',
  'community_likes',
  'community_memberships',
  'reports',
];

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

function getDbNameFromConfig(cfg, fallback) {
  if (cfg.database) return cfg.database;
  if (cfg.uri) {
    const name = new URL(cfg.uri).pathname.replace(/^\//, '');
    if (name) return name;
  }
  return fallback;
}

async function getColumns(conn, databaseName, tableName) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME, DATA_TYPE, EXTRA
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [databaseName, tableName],
  );
  return rows;
}

async function migrateTable(sourceConn, targetConn, sourceDb, targetDb, tableName, options) {
  const sourceCols = await getColumns(sourceConn, sourceDb, tableName);
  if (sourceCols.length === 0) {
    return { tableName, sourceCount: 0, targetCount: 0, skipped: true };
  }

  const targetCols = await getColumns(targetConn, targetDb, tableName);
  const sourceColSet = new Set(sourceCols.map((c) => c.COLUMN_NAME));
  const targetColMap = new Map(targetCols.map((c) => [c.COLUMN_NAME, c]));

  // Map matching columns plus legacy venues POINT -> latitude/longitude
  const selectExpressions = [];
  const insertColumns = [];
  const jsonColumns = new Set();

  for (const col of targetCols) {
    if (col.DATA_TYPE.toLowerCase() === 'json') {
      jsonColumns.add(col.COLUMN_NAME);
    }
    if (sourceColSet.has(col.COLUMN_NAME)) {
      selectExpressions.push(`\`${col.COLUMN_NAME}\``);
      insertColumns.push(col.COLUMN_NAME);
    } else if (
      tableName === 'venues' &&
      col.COLUMN_NAME === 'latitude' &&
      sourceColSet.has('location_coordinates')
    ) {
      selectExpressions.push('COALESCE(ST_Y(`location_coordinates`), 0.0000000) AS `latitude`');
      insertColumns.push('latitude');
    } else if (
      tableName === 'venues' &&
      col.COLUMN_NAME === 'longitude' &&
      sourceColSet.has('location_coordinates')
    ) {
      selectExpressions.push('COALESCE(ST_X(`location_coordinates`), 0.0000000) AS `longitude`');
      insertColumns.push('longitude');
    }
  }

  const [rows] = await sourceConn.query(
    `SELECT ${selectExpressions.join(', ')} FROM \`${tableName}\``,
  );

  if (rows.length > 0) {
    const colListSql = insertColumns.map((c) => `\`${c}\``).join(', ');
    const rowPlaceholders = `(${insertColumns.map(() => '?').join(', ')})`;
    const insertVerb = options.useInsertIgnore ? 'INSERT IGNORE INTO' : 'INSERT INTO';

    for (const batch of chunkArray(rows, 200)) {
      const values = [];
      const placeholders = [];
      for (const row of batch) {
        placeholders.push(rowPlaceholders);
        for (const colName of insertColumns) {
          let val = row[colName];
          if (jsonColumns.has(colName) && val !== null && val !== undefined && typeof val === 'object') {
            val = JSON.stringify(val);
          }
          values.push(val);
        }
      }
      await targetConn.query(
        `${insertVerb} \`${tableName}\` (${colListSql}) VALUES ${placeholders.join(', ')}`,
        values,
      );
    }

    const idMeta = targetColMap.get('id');
    if (idMeta && idMeta.EXTRA && idMeta.EXTRA.toLowerCase().includes('auto_increment')) {
      const [[maxRow]] = await targetConn.query(`SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM \`${tableName}\``);
      const nextId = Math.max(1, Math.floor(Number(maxRow.nextId) || 1));
      await targetConn.query(`ALTER TABLE \`${tableName}\` AUTO_INCREMENT = ${nextId}`);
    }
  }

  const [[targetCountRow]] = await targetConn.query(
    `SELECT COUNT(*) AS cnt FROM \`${tableName}\``,
  );
  return {
    tableName,
    sourceCount: rows.length,
    targetCount: Number(targetCountRow.cnt),
    skipped: false,
  };
}

async function main() {
  const cleanTarget = process.argv.includes('--clean-target');

  if (!process.env.SOURCE_DB_URL && !process.env.SOURCE_DB_HOST) {
    throw new Error(
      'Set SOURCE_DB_HOST / SOURCE_DB_PORT / SOURCE_DB_USER / SOURCE_DB_PASSWORD / SOURCE_DB_NAME (or SOURCE_DB_URL) for the Railway source database.',
    );
  }

  const targetPrefix = process.env.TARGET_DB_HOST || process.env.TARGET_DB_URL ? 'TARGET_DB' : 'DB';
  const sourceCfg = buildMysql2Config('SOURCE_DB');
  const targetCfg = buildMysql2Config(targetPrefix);

  if (!targetCfg.uri && !process.env[`${targetPrefix}_HOST`]) {
    throw new Error(
      'Configure TiDB Cloud target variables via DB_* (or TARGET_DB_*) in backend/.env.',
    );
  }

  const sourceDb = getDbNameFromConfig(sourceCfg, 'sportlk_db');
  const targetDb = getDbNameFromConfig(targetCfg, 'sportlk_db');

  console.log(`Source (Railway): ${sourceCfg.uri ? 'URI' : `${sourceCfg.host}:${sourceCfg.port}/${sourceDb}`}`);
  console.log(`Target (TiDB):    ${targetCfg.uri ? 'URI' : `${targetCfg.host}:${targetCfg.port}/${targetDb}`}`);

  if (cleanTarget) assertDestructiveAllowed(targetDb);

  const sourceConn = await createDbConnection(mysql, 'SOURCE_DB');
  const targetConn = await createDbConnection(mysql, targetPrefix, { database: undefined });

  try {
    console.log('1. Preparing TiDB Cloud schema...');
    await ensureTiDbSchema(targetConn, targetDb);

    console.log('2. Migrating tables...');
    await targetConn.query('SET FOREIGN_KEY_CHECKS = 0;');

    const tableOrder = cleanTarget ? [...TABLE_MIGRATION_ORDER].reverse() : TABLE_MIGRATION_ORDER;
    if (cleanTarget) {
      for (const tbl of tableOrder) {
        await targetConn.query(`TRUNCATE TABLE \`${tbl}\``);
      }
    }

    const report = [];
    for (const tableName of TABLE_MIGRATION_ORDER) {
      const res = await migrateTable(sourceConn, targetConn, sourceDb, targetDb, tableName, {
        useInsertIgnore: !cleanTarget,
      });
      report.push(res);
      if (!res.skipped) {
        console.log(`  - ${tableName}: source=${res.sourceCount}, target=${res.targetCount}`);
      }
    }

    await targetConn.query('SET FOREIGN_KEY_CHECKS = 1;');
    console.log('Migration complete!');
  } finally {
    await targetConn.query('SET FOREIGN_KEY_CHECKS = 1;').catch(() => {});
    await sourceConn.end();
    await targetConn.end();
  }
}

main().catch((err) => {
  console.error('Migration Railway -> TiDB failed:', err.code || err.message);
  if (err.stack) console.error(err.stack);
  process.exit(1);
});

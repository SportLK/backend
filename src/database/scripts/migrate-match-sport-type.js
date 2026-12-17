const mysql = require('mysql2/promise');
const { createDbConnection } = require('./tidb-connection');

async function migrateMatchSportType() {
  const connection = await createDbConnection(mysql, 'DB');

  try {
    const [columns] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'matches' AND COLUMN_NAME = 'sport_type'`,
      [process.env.DB_NAME || 'sportlk_db'],
    );

    if (columns.length === 0) {
      await connection.query(
        `ALTER TABLE matches ADD COLUMN sport_type ENUM('CRICKET','FOOTBALL','FUTSAL','BADMINTON','BASKETBALL','VOLLEYBALL') NULL AFTER tournament_id`,
      );
      console.log('Added nullable matches.sport_type column.');
    } else {
      console.log('matches.sport_type already exists; no schema change needed.');
    }
  } finally {
    await connection.end();
  }
}

migrateMatchSportType().catch((error) => {
  console.error('Match schema migration failed:', error.code || error.message);
  process.exitCode = 1;
});

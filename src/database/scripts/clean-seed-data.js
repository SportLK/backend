const mysql = require('mysql2/promise');
const { createDbConnection } = require('./tidb-connection');
const { assertDestructiveAllowed } = require('./destructive-guard');

async function cleanSeedData() {
  const conn = await createDbConnection(mysql, 'DB');
  try {
    const [[{ name }]] = await conn.query('SELECT DATABASE() AS name');
    assertDestructiveAllowed(name);
  } catch (error) {
    await conn.end();
    throw error;
  }

  console.log('Cleaning seed data from the configured database...');
  await conn.query('SET FOREIGN_KEY_CHECKS = 0;');
  await conn.query('TRUNCATE TABLE match_scores;');
  await conn.query('TRUNCATE TABLE matches;');
  await conn.query('TRUNCATE TABLE tournament_brackets;');
  await conn.query('TRUNCATE TABLE tournament_registrations;');
  await conn.query('TRUNCATE TABLE tournament_reports;');
  await conn.query('TRUNCATE TABLE tournaments;');
  await conn.query('TRUNCATE TABLE team_challenges;');
  await conn.query('TRUNCATE TABLE team_invitations;');
  await conn.query('TRUNCATE TABLE team_members;');
  await conn.query('TRUNCATE TABLE team_reports;');
  await conn.query('TRUNCATE TABLE teams;');
  await conn.query('TRUNCATE TABLE venue_bookings;');
  await conn.query('TRUNCATE TABLE venue_facilities;');
  await conn.query('TRUNCATE TABLE venues;');
  await conn.query('TRUNCATE TABLE post_comments;');
  await conn.query('TRUNCATE TABLE post_likes;');
  await conn.query('TRUNCATE TABLE post_reports;');
  await conn.query('TRUNCATE TABLE posts;');
  await conn.query('TRUNCATE TABLE community_comments;');
  await conn.query('TRUNCATE TABLE community_likes;');
  await conn.query('TRUNCATE TABLE community_memberships;');
  await conn.query('TRUNCATE TABLE community_posts;');
  await conn.query('TRUNCATE TABLE communities;');
  await conn.query('TRUNCATE TABLE notifications;');
  await conn.query('TRUNCATE TABLE role_applications;');
  await conn.query('TRUNCATE TABLE reports;');
  await conn.query('TRUNCATE TABLE payments;');
  await conn.query('TRUNCATE TABLE password_reset_tokens;');
  await conn.query('TRUNCATE TABLE user_sports_interests;');
  // Every admin account stays
  await conn.query("DELETE FROM users WHERE base_role <> 'ADMIN';");
  await conn.query('SET FOREIGN_KEY_CHECKS = 1;');

  const [users] = await conn.query('SELECT id, email, full_name, base_role FROM users;');
  console.log('Cleaned database! Remaining users:', users);
  await conn.end();
}

cleanSeedData().catch((error) => {
  console.error(error.message);
  process.exit(1);
});


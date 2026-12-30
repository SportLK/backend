/**
 * Scripts that delete data must be told, by name, which database they may empty:
 *   npm run db:clean-seed -- --confirm-delete=my_dev_db
 * A production environment is refused even then.
 */
function assertDestructiveAllowed(databaseName, argv = process.argv, env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to delete data while NODE_ENV=production.');
  }
  const confirmed = argv.find((arg) => arg.startsWith('--confirm-delete='))?.split('=')[1];
  if (!databaseName || confirmed !== databaseName) {
    throw new Error(
      `This deletes almost everything in database "${databaseName}". ` +
        `Back it up, then run again with --confirm-delete=${databaseName} if that is really the target.`,
    );
  }
}

module.exports = { assertDestructiveAllowed };

/**
 * Integration tests never read backend/.env: every setting the app looks at is set here first,
 * and dotenv/ConfigModule do not override variables that already exist.
 */
export const TEST_DB_NAME = process.env.TEST_DB_NAME ?? 'sportlk_test';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', 'tidb']);

export function applyTestEnv(): void {
  const host = process.env.TEST_DB_HOST ?? '127.0.0.1';
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`Refusing to run integration tests against non-local database host "${host}".`);
  }
  if (!TEST_DB_NAME.endsWith('_test')) {
    throw new Error('TEST_DB_NAME must end with "_test"; the test run drops and recreates it.');
  }
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: '',
    DB_URL: '',
    DB_HOST: host,
    DB_PORT: process.env.TEST_DB_PORT ?? '14000',
    DB_USER: process.env.TEST_DB_USER ?? 'root',
    DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? '',
    DB_NAME: TEST_DB_NAME,
    DB_SSL: 'false',
    DB_SSL_CA: '',
    DB_SSL_REJECT_UNAUTHORIZED: '',
    PORT: '',
    DB_SYNCHRONIZE: 'false',
    DB_POOL_SIZE: '5',
    DB_TIMEZONE: '',
    JWT_ACCESS_SECRET: 'integration-test-access-secret-000000000000',
    JWT_REFRESH_SECRET: 'integration-test-refresh-secret-00000000000',
    ADMIN_EMAIL: 'admin@test.sportlk.local',
    ADMIN_PASSWORD: 'Admin-Test-Password-1',
    ADMIN_NAME: 'Test Admin',
    // Tests replace fetch, so no email leaves the computer.
    EMAIL_PROVIDER: 'brevo',
    BREVO_API_KEY: 'integration-test-key',
    EMAIL_FROM: 'no-reply@test.sportlk.local',
    EMAIL_FROM_NAME: 'SportLK',
    PASSWORD_RESET_URL: 'http://localhost:3001/reset-password',
    CORS_ORIGIN: 'http://localhost:3001,https://admin.example.com,https://sportlk-admin-*.vercel.app',
    TRUST_PROXY: '',
    AUTH_RATE_LIMIT: process.env.AUTH_RATE_LIMIT ?? '10',
  });
}

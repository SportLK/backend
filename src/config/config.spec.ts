import { buildDatabaseConfig } from '../database/db-config';
import { isOriginAllowed } from './cors';
import { jwtSecrets } from './jwt-secrets';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { assertDestructiveAllowed } = require('../database/scripts/destructive-guard');

describe('configuration', () => {
  const original = { ...process.env };
  const set = (values: Record<string, string>) => {
    for (const key of Object.keys(process.env)) if (/^(DB_|DATABASE_URL|CORS_|NODE_ENV|VERCEL)/.test(key)) delete process.env[key];
    Object.assign(process.env, values);
  };
  afterAll(() => { process.env = original; });

  it('refuses missing, short or repeated JWT secrets', () => {
    const [a, b] = ['a'.repeat(32), 'b'.repeat(32)];
    expect(jwtSecrets({ JWT_ACCESS_SECRET: a, JWT_REFRESH_SECRET: b })).toEqual({ access: a, refresh: b });
    expect(() => jwtSecrets({})).toThrow('JWT_ACCESS_SECRET');
    expect(() => jwtSecrets({ JWT_ACCESS_SECRET: a, JWT_REFRESH_SECRET: 'short' })).toThrow('JWT_REFRESH_SECRET');
    expect(() => jwtSecrets({ JWT_ACCESS_SECRET: a, JWT_REFRESH_SECRET: a })).toThrow('different');
  });

  it('turns on verified TLS for TiDB Cloud and never synchronises its schema', () => {
    set({ DB_HOST: 'gateway01.example.prod.aws.tidbcloud.com', DB_SYNCHRONIZE: 'true', NODE_ENV: 'development' });
    const config = buildDatabaseConfig() as any;
    expect(config.port).toBe(4000);
    expect(config.ssl).toMatchObject({ minVersion: 'TLSv1.2', rejectUnauthorized: true });
    expect(config.synchronize).toBe(false);
  });

  it('keeps the connection pool small and short-lived on Vercel', () => {
    const pool = () => (buildDatabaseConfig() as any).extra;
    set({ DB_HOST: 'gateway01.example.prod.aws.tidbcloud.com', VERCEL: '1' });
    expect(pool()).toMatchObject({ connectionLimit: 5, maxIdle: 2, idleTimeout: 5000 });
    set({ DB_HOST: 'gateway01.example.prod.aws.tidbcloud.com', VERCEL: '1', DB_POOL_SIZE: '3' });
    expect(pool().connectionLimit).toBe(3);
    set({ DB_HOST: 'gateway01.example.prod.aws.tidbcloud.com' });
    expect(pool()).toMatchObject({ connectionLimit: 10, idleTimeout: 20000 });
  });

  it('never synchronises in production', () => {
    set({ DB_HOST: '127.0.0.1', DB_SYNCHRONIZE: 'true', NODE_ENV: 'production' });
    expect(buildDatabaseConfig().synchronize).toBe(false);
  });

  it('matches origins exactly, with "*" covering one part of the host only', () => {
    set({ NODE_ENV: 'production', CORS_ORIGIN: 'https://admin.example.com/, https://app-*.vercel.app' });
    expect(isOriginAllowed('https://admin.example.com')).toBe(true);
    expect(isOriginAllowed('https://app-pr-12.vercel.app')).toBe(true);
    for (const bad of ['http://admin.example.com', 'https://admin.example.com.evil.io', 'https://app-x.evil.vercel.app', 'http://localhost:3001', 'null']) {
      expect(isOriginAllowed(bad)).toBe(false);
    }
  });

  it('allows private network origins only outside production', () => {
    set({ NODE_ENV: 'development', CORS_ORIGIN: '' });
    expect(isOriginAllowed('http://10.255.161.222:8081')).toBe(true);
    expect(isOriginAllowed('https://evil.example')).toBe(false);
  });

  it('makes destructive scripts name their target, and blocks them in production', () => {
    expect(() => assertDestructiveAllowed('dev_db', [], {})).toThrow('--confirm-delete=dev_db');
    expect(() => assertDestructiveAllowed('dev_db', ['--confirm-delete=other'], {})).toThrow();
    expect(() => assertDestructiveAllowed('dev_db', ['--confirm-delete=dev_db'], { NODE_ENV: 'production' })).toThrow('production');
    expect(() => assertDestructiveAllowed('dev_db', ['--confirm-delete=dev_db'], {})).not.toThrow();
  });
});

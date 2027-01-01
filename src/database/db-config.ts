import * as fs from 'fs';
import * as path from 'path';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { attachDatabasePool } from '@vercel/functions';
import type { Pool } from 'mysql2';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { ALL_ENTITIES } from './entities';

function resolveSslCertificate(caInput?: string): string | undefined {
  if (!caInput || !caInput.trim()) return undefined;
  const trimmed = caInput.trim();
  if (trimmed.includes('BEGIN CERTIFICATE')) {
    return trimmed.replace(/\\n/g, '\n');
  }

  const candidates = [
    path.resolve(trimmed),
    path.resolve(process.cwd(), trimmed),
    path.resolve(__dirname, '../../', trimmed),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }

  throw new Error(`DB_SSL_CA certificate file not found: ${trimmed}`);
}

/**
 * Builds TypeORM MySQL/TiDB Cloud connection options from environment variables.
 * Automatically enforces TLSv1.2 and keep-alive pooling for *.tidbcloud.com clusters.
 */
export function buildDatabaseConfig(): TypeOrmModuleOptions {
  const connectionUrl = process.env.DATABASE_URL || process.env.DB_URL;
  const host = process.env.DB_HOST ?? '127.0.0.1';
  const isTiDbCloud =
    host.toLowerCase().endsWith('.tidbcloud.com') ||
    (connectionUrl?.toLowerCase().includes('.tidbcloud.com') ?? false);

  const sslEnabled =
    process.env.DB_SSL === 'true' ||
    (isTiDbCloud && process.env.DB_SSL !== 'false');

  // Several instances can run side by side on Vercel, each with its own pool, so each one stays small.
  const onVercel = Boolean(process.env.VERCEL);

  const ca = resolveSslCertificate(process.env.DB_SSL_CA);
  const rejectUnauthorized =
    process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true'
      ? true
      : process.env.DB_SSL_REJECT_UNAUTHORIZED === 'false'
        ? false
        : isTiDbCloud || Boolean(ca);

  const ssl = sslEnabled
    ? {
        minVersion: 'TLSv1.2' as const,
        rejectUnauthorized,
        ...(ca ? { ca } : {}),
      }
    : undefined;

  return {
    type: 'mysql',
    ...(connectionUrl
      ? { url: connectionUrl }
      : {
          host,
          port: Number(process.env.DB_PORT ?? (isTiDbCloud ? 4000 : 3306)),
          username: process.env.DB_USER ?? 'root',
          password: process.env.DB_PASSWORD ?? '',
          database: process.env.DB_NAME ?? 'sportlk_db',
        }),
    charset: 'utf8mb4',
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS ?? 25000),
    entities: ALL_ENTITIES,
    autoLoadEntities: true,
    // Schema sync can drop columns, so it never runs against TiDB Cloud or in production.
    synchronize:
      !isTiDbCloud &&
      process.env.NODE_ENV !== 'production' &&
      process.env.DB_SYNCHRONIZE !== 'false',
    // How DATETIME values are read and written. Unset keeps the server's local time zone (see README).
    ...(process.env.DB_TIMEZONE ? { timezone: process.env.DB_TIMEZONE } : {}),
    retryAttempts: 5,
    retryDelay: 3000,
    ssl,
    extra: {
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      waitForConnections: true,
      connectionLimit: Number(process.env.DB_POOL_SIZE || (onVercel ? 5 : 10)),
      maxIdle: Number(process.env.DB_POOL_MAX_IDLE || (isTiDbCloud ? 2 : 5)),
      idleTimeout: Number(process.env.DB_POOL_IDLE_TIMEOUT_MS || (onVercel ? 5000 : isTiDbCloud ? 20000 : 60000)),
    },
  };
}

/** Connects, and on Vercel closes idle connections before an instance is paused between requests. */
export async function connectDatabase(options?: DataSourceOptions): Promise<DataSource> {
  const dataSource = await new DataSource(options as DataSourceOptions).initialize();
  if (process.env.VERCEL) {
    const { pool } = dataSource.driver as unknown as { pool: Pool };
    // The helper keeps the instance running for this long after a request, and for a minute if it finds no value.
    const { config } = pool as unknown as { config: { idleTimeout: number; connectionConfig: { idleTimeout?: number } } };
    config.connectionConfig.idleTimeout = config.idleTimeout;
    attachDatabasePool(pool);
  }
  return dataSource;
}

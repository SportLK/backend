const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

function resolveSslCertificate(caInput) {
  if (!caInput || !caInput.trim()) return undefined;
  const trimmed = caInput.trim();
  if (trimmed.includes('BEGIN CERTIFICATE')) {
    return trimmed.replace(/\\n/g, '\n');
  }

  const candidates = [
    path.resolve(trimmed),
    path.resolve(process.cwd(), trimmed),
    path.resolve(__dirname, '../../../', trimmed),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }

  throw new Error(`SSL CA certificate file not found: ${trimmed}`);
}

function buildMysql2Config(prefix = 'DB', overrides = {}) {
  const urlKey = prefix === 'DB' ? process.env.DATABASE_URL || process.env.DB_URL : process.env[`${prefix}_URL`];
  const host = process.env[`${prefix}_HOST`] || '';
  const isTiDbCloud =
    host.toLowerCase().endsWith('.tidbcloud.com') ||
    (urlKey ? urlKey.toLowerCase().includes('.tidbcloud.com') : false);

  const sslFlag = process.env[`${prefix}_SSL`];
  const sslEnabled = sslFlag === 'true' || (isTiDbCloud && sslFlag !== 'false');
  const ca = resolveSslCertificate(process.env[`${prefix}_SSL_CA`]);

  const rejectFlag = process.env[`${prefix}_SSL_REJECT_UNAUTHORIZED`];
  const rejectUnauthorized =
    rejectFlag === 'true'
      ? true
      : rejectFlag === 'false'
        ? false
        : isTiDbCloud || Boolean(ca);

  const ssl = sslEnabled
    ? {
        minVersion: 'TLSv1.2',
        rejectUnauthorized,
        ...(ca ? { ca } : {}),
      }
    : undefined;

  const baseConfig = urlKey
    ? { uri: urlKey, ssl }
    : {
        host: host || '127.0.0.1',
        port: Number(process.env[`${prefix}_PORT`] || (isTiDbCloud ? 4000 : 3306)),
        user: process.env[`${prefix}_USER`] || 'root',
        password: process.env[`${prefix}_PASSWORD`] || '',
        database: process.env[`${prefix}_NAME`] || 'sportlk_db',
        ssl,
      };

  return {
    ...baseConfig,
    charset: 'utf8mb4',
    connectTimeout: Number(process.env[`${prefix}_CONNECT_TIMEOUT_MS`] || 15000),
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    ...overrides,
  };
}

async function createDbConnection(mysql, prefix = 'DB', overrides = {}) {
  const config = buildMysql2Config(prefix, overrides);
  if (config.uri) {
    const { uri, ...rest } = config;
    return mysql.createConnection({ uri, ...rest });
  }
  return mysql.createConnection(config);
}

module.exports = {
  buildMysql2Config,
  createDbConnection,
  resolveSslCertificate,
};

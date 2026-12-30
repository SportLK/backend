import { Logger } from '@nestjs/common';

type OriginCallback = (error: Error | null, allow?: boolean) => void;

const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/** `*` stands for one part of a host name, so `https://app-*.vercel.app` covers preview deployments. */
function toMatcher(entry: string): (origin: string) => boolean {
  if (!entry.includes('*')) return (origin) => origin === entry;
  const pattern = entry.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9-]+');
  const regex = new RegExp(`^${pattern}$`, 'i');
  return (origin) => regex.test(origin);
}

/**
 * Decides which browser origins may call the API, from the comma-separated CORS_ORIGIN variable.
 * Outside production, localhost and private-network origins are also allowed for local development.
 * Requests without an Origin header (the native app, health checks) are not subject to CORS.
 */
export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const entries = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (entries.some((entry) => toMatcher(entry)(origin))) return true;
  if (process.env.NODE_ENV === 'production') return false;
  try {
    return PRIVATE_HOST.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export const corsOptions = {
  origin: (origin: string | undefined, callback: OriginCallback) => callback(null, isOriginAllowed(origin)),
  credentials: true,
};

export function warnIfCorsUnset(): void {
  if (process.env.NODE_ENV === 'production' && !process.env.CORS_ORIGIN?.trim()) {
    new Logger('CORS').warn('CORS_ORIGIN is empty: browsers, including the admin site, cannot call this API.');
  }
}

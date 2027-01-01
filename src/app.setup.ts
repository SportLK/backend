import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression = require('compression');
import { json, urlencoded, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppService } from './app.service';
import { CorsIoAdapter } from './common/cors-io.adapter';
import { DatabaseExceptionFilter } from './common/database-exception.filter';
import { corsOptions, warnIfCorsUnset } from './config/cors';

/** Applies the HTTP configuration shared by the real server and the integration tests. */
export function configureApp(app: INestApplication): INestApplication {
  // Vercel puts one proxy in front, which sets the address of the caller itself.
  const trustProxy = process.env.TRUST_PROXY?.trim() || (process.env.VERCEL ? '1' : '');
  if (trustProxy) {
    // Number of reverse proxies in front of the API, so rate limiting sees the real client address.
    const hops = Number(trustProxy);
    (app as NestExpressApplication).set('trust proxy', Number.isInteger(hops) ? hops : trustProxy);
  }
  // This is a JSON API used from other origins: CSP belongs to the sites that render HTML.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  // Lists carry pictures. A compressed answer is sent in pieces, which Vercel does not limit to 4.5 MB.
  app.use(compression());
  app.use(json({ limit: '5mb' }));
  app.use(urlencoded({ extended: true, limit: '5mb' }));
  app.setGlobalPrefix('api/v1');
  // The same answer as /api/v1/health, where uptime checks usually look.
  app.getHttpAdapter().get('/health', (_request: Request, response: Response) => {
    response.json(app.get(AppService).getHealthStatus());
  });
  warnIfCorsUnset();
  app.enableCors(corsOptions);
  app.useWebSocketAdapter(new CorsIoAdapter(app));
  app.useGlobalFilters(new DatabaseExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.enableShutdownHooks();
  return app;
}

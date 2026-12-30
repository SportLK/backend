import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';
import { corsOptions, isOriginAllowed } from '../config/cors';

/** Applies the HTTP origin rules to WebSocket upgrades, which browsers do not protect with CORS. */
export class CorsIoAdapter extends IoAdapter {
  createIOServer(port: number, options?: ServerOptions) {
    return super.createIOServer(port, {
      ...options,
      cors: corsOptions,
      allowRequest: (req, callback) => callback(null, isOriginAllowed(req.headers.origin)),
    } as ServerOptions);
  }
}

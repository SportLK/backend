import { CanActivate, ForbiddenException, Injectable } from '@nestjs/common';

/** Blocks development helpers, such as the demo data seeders, on a production server. */
@Injectable()
export class NotInProductionGuard implements CanActivate {
  canActivate(): boolean {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('Demo data cannot be created in production');
    }
    return true;
  }
}

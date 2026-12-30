import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { UsersService } from '../users/users.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly users: UsersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: unknown }>();
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Bearer token required');
    let payload: { sub: string };
    try {
      payload = await this.jwt.verifyAsync<{ sub: string }>(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
    // Outside the try block on purpose: a database outage is not an invalid token,
    // and answering 401 for it would sign people out.
    const user = await this.users.findById(payload.sub);
    if (!user || user.status !== 'active') throw new UnauthorizedException('Invalid or expired access token');
    request.user = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      roles: user.roles,
      status: user.status,
    };
    return true;
  }
}

/** For public endpoints that show more to a signed-in user. No token means anonymous; a bad token is still refused. */
@Injectable()
export class OptionalJwtAuthGuard extends JwtAuthGuard {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!context.switchToHttp().getRequest<Request>().headers.authorization) return true;
    return super.canActivate(context);
  }
}

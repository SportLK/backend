import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Counts attempts per client address and email, so guessing one account is limited
 * without locking out other people who share the same network address.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const email = /\/(login|forgot-password)$/.test(req.path ?? '') ? String(req.body?.email ?? '').toLowerCase().slice(0, 150) : '';
    return `${req.ip}|${email}`;
  }

  protected async throwThrottlingException(): Promise<void> {
    throw new HttpException('Too many attempts. Please wait a minute and try again.', HttpStatus.TOO_MANY_REQUESTS);
  }
}

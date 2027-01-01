import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { InjectRepository } from '@nestjs/typeorm';
import { waitUntil } from '@vercel/functions';
import { compare, hash } from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { IsNull, Repository } from 'typeorm';
import { jwtSecrets } from '../config/jwt-secrets';
import { User } from '../users/user.entity';
import { UsersService } from '../users/users.service';
import { PasswordResetToken } from '../database/entities/password-reset-token.entity';
import { LoginDto, RegisterDto } from './auth.dto';
import { passwordResetEmail } from './email-templates';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private sesClient?: SESv2Client;

  constructor(
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(PasswordResetToken) private readonly resetRepo: Repository<PasswordResetToken>,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.users.findByEmail(email)) throw new ConflictException('Email is already registered');
    const account = this.userRepo.create({
      email,
      passwordHash: await hash(dto.password, 12),
      fullName: dto.displayName,
      city: dto.city ?? null,
      sports: [],
    });
    const user = await this.userRepo.save(account).catch((error) => {
      // Two sign-ups with one email can both pass the check above; the unique key decides.
      if (error?.driverError?.code === 'ER_DUP_ENTRY') throw new ConflictException('Email is already registered');
      throw error;
    });
    return this.issue(user);
  }

  async login(dto: LoginDto) {
    const user = await this.users.findForLogin(dto.email);
    if (!user || !(await compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Email or password is incorrect');
    }
    if (user.status !== 'active') throw new UnauthorizedException('This account is not active');
    return this.issue(user);
  }

  /**
   * Answers the same way, and just as fast, whether or not the account exists. Storing the token
   * and sending the email continue after the answer; a failure there only shows up in the log.
   */
  async requestPasswordReset(rawEmail: string) {
    this.emailSettings();
    const email = rawEmail.toLowerCase().trim();
    const user = await this.users.findByEmail(email);
    if (user?.status === 'active') {
      // Vercel pauses an instance once it has answered, unless it is told that work is still running.
      waitUntil(this.deliverReset(user.email).catch((error) => {
        this.logger.error(`Password reset could not be delivered: ${error instanceof Error ? error.message : 'unknown error'}`);
      }));
    }
    return { message: 'If an account exists for that email, a reset link will be sent.' };
  }

  private async deliverReset(email: string) {
    const token = randomBytes(32).toString('base64url');
    await this.resetRepo.delete({ userEmail: email });
    const record = await this.resetRepo.save(this.resetRepo.create({
      userEmail: email,
      tokenHash: this.digest(token),
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      usedAt: null,
    }));
    try {
      await this.sendResetEmail(email, token);
    } catch (error) {
      await this.resetRepo.delete(record.id);
      throw error;
    }
  }

  async resetPassword(token: string, password: string) {
    const invalid = () => new BadRequestException('This password reset link is invalid or expired. Request a new one.');
    const reset = await this.resetRepo.findOne({ where: { tokenHash: this.digest(token) } });
    if (!reset || reset.usedAt || reset.expiresAt.getTime() <= Date.now()) throw invalid();
    const user = await this.users.findByEmail(reset.userEmail);
    if (!user || user.status !== 'active') throw invalid();
    if (user.roles.includes('admin') && password.length < 12) {
      throw new BadRequestException('An admin password needs at least 12 characters.');
    }
    const passwordHash = await hash(password, 12);
    await this.resetRepo.manager.transaction(async (tx) => {
      // The condition lets only one of several simultaneous requests use the link.
      const used = await tx.update(PasswordResetToken, { id: reset.id, usedAt: IsNull() }, { usedAt: new Date() });
      if (used.affected !== 1) throw invalid();
      await tx.update(User, user.id, { passwordHash, refreshTokenHash: null });
    });
    return { message: 'Your password has been reset. You can now sign in.' };
  }

  private emailSettings() {
    const apiKey = process.env.BREVO_API_KEY;
    const from = process.env.EMAIL_FROM;
    const provider = (process.env.EMAIL_PROVIDER || (apiKey ? 'brevo' : 'ses')).toLowerCase();
    const resetPage = process.env.PASSWORD_RESET_URL?.trim()
      || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3002/reset-password');
    const missing = !from ? 'EMAIL_FROM' : provider === 'brevo' && !apiKey ? 'BREVO_API_KEY' : !resetPage ? 'PASSWORD_RESET_URL' : '';
    if (!from || missing) {
      this.logger.error(`Password reset is not configured: ${missing} is missing.`);
      throw new ServiceUnavailableException('Password reset is not available right now. Please contact SportLK support.');
    }
    return { apiKey, from, provider, resetPage };
  }

  private async sendResetEmail(email: string, token: string) {
    const { apiKey, from, provider, resetPage } = this.emailSettings();
    const resetUrl = new URL(resetPage);
    resetUrl.searchParams.set('token', token);
    const resetLink = resetUrl.toString();
    const emailTemplate = passwordResetEmail(resetLink);
    const fromName = process.env.EMAIL_FROM_NAME || 'SportLK';
    const { subject, textContent, htmlContent } = emailTemplate;

    if (provider === 'ses') {
      this.sesClient ??= new SESv2Client({ region: process.env.AWS_SES_REGION || process.env.AWS_REGION || 'ap-south-1' });
      try {
        await this.sesClient.send(new SendEmailCommand({
          FromEmailAddress: `"${fromName.replace(/"/g, '')}" <${from}>`,
          Destination: { ToAddresses: [email] },
          Content: {
            Simple: {
              Subject: { Data: subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: textContent, Charset: 'UTF-8' },
                Html: { Data: htmlContent, Charset: 'UTF-8' },
              },
            },
          },
        }));
      } catch (error) {
        const name = error instanceof Error ? error.name : 'UnknownError';
        const message = error instanceof Error
          ? error.message.replace(/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/gi, '[email redacted]').slice(0, 240)
          : 'No error details returned';
        throw new Error(`SES ${name}: ${message}`);
      }
      return;
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey as string,
        accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: fromName, email: from },
        to: [{ email }],
        subject,
        textContent,
        htmlContent,
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as {
        code?: unknown;
        message?: unknown;
      };
      const code = typeof body.code === 'string' ? ` ${body.code}` : '';
      const message = typeof body.message === 'string'
        ? body.message.replace(/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/gi, '[email redacted]').slice(0, 240)
        : 'No error details returned';
      throw new Error(`Brevo returned HTTP ${response.status}${code}: ${message}`);
    }
  }

  async refresh(refreshToken: string) {
    let payload: { sub: string };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, { secret: jwtSecrets().refresh });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    const user = await this.userRepo.createQueryBuilder('user')
      .addSelect('user.refreshTokenHash')
      .where('user.id = :id', { id: payload.sub })
      .getOne();
    if (!user || user.status !== 'active' || user.refreshTokenHash !== this.digest(refreshToken)) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }
    return this.issue(user);
  }

  async logout(userId: string) {
    await this.userRepo.update(userId, { refreshTokenHash: null });
    return { success: true };
  }

  private async issue(user: User) {
    const claims = { sub: user.id, email: user.email, roles: user.roles };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: '15m' });
    const refreshToken = await this.jwt.signAsync(claims, {
      secret: jwtSecrets().refresh,
      expiresIn: '30d',
      // Makes every refresh token unique, so a rotated token cannot equal the one it replaces.
      jwtid: randomUUID(),
    });
    user.refreshTokenHash = this.digest(refreshToken);
    await this.userRepo.update(user.id, { refreshTokenHash: user.refreshTokenHash });
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName || user.displayName || 'Player',
        displayName: user.displayName || user.fullName || 'Player',
        roles: user.roles || ['player'],
        status: user.status || 'active',
        sports: user.sports ?? [],
        city: user.city ?? '',
        activeWorkspace: user.activeWorkspace,
      },
    };
  }

  private digest(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
}

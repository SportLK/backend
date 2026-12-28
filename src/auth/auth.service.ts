import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { InjectRepository } from '@nestjs/typeorm';
import { compare, hash } from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { Repository } from 'typeorm';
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
    const user = await this.userRepo.save(this.userRepo.create({
      email,
      passwordHash: await hash(dto.password, 12),
      fullName: dto.displayName,
      city: dto.city ?? null,
      sports: [],
    }));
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

  async requestPasswordReset(rawEmail: string) {
    const email = rawEmail.toLowerCase().trim();
    const user = await this.users.findByEmail(email);
    if (!user || user.status !== 'active') return { message: 'If an account exists for that email, a reset link will be sent.' };

    const token = randomBytes(32).toString('base64url');
    let resetRecord: PasswordResetToken;
    try {
      await this.resetRepo.delete({ userEmail: email });
      resetRecord = await this.resetRepo.save(this.resetRepo.create({
        userEmail: email,
        tokenHash: this.digest(token),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        usedAt: null,
      }));
    } catch (error) {
      const code = typeof error === 'object' && error && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
      this.logger.error(`Password reset token could not be stored in the database (${code}).`);
      throw new InternalServerErrorException('Could not prepare the password reset. Please try again later.');
    }

    try {
      await this.sendResetEmail(email, token);
    } catch (error) {
      await this.resetRepo.delete(resetRecord.id).catch(() => undefined);
      const details = error instanceof Error ? error.message : 'Unknown provider error';
      this.logger.error(`Password reset email delivery failed: ${details}`);
      throw new InternalServerErrorException('Could not send the reset email. Please try again later.');
    }
    return { message: 'If an account exists for that email, a reset link will be sent.' };
  }

  async resetPassword(token: string, password: string) {
    const reset = await this.resetRepo.findOne({ where: { tokenHash: this.digest(token) } });
    if (!reset || reset.usedAt || reset.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('This password reset link is invalid or expired. Request a new one.');
    }
    const user = await this.users.findByEmail(reset.userEmail);
    if (!user || user.status !== 'active') {
      throw new BadRequestException('This password reset link is invalid or expired. Request a new one.');
    }
    await this.userRepo.update(user.id, {
      passwordHash: await hash(password, 12),
      refreshTokenHash: null,
    });
    await this.resetRepo.update(reset.id, { usedAt: new Date() });
    return { message: 'Your password has been reset. You can now sign in.' };
  }

  private async sendResetEmail(email: string, token: string) {
    const apiKey = process.env.BREVO_API_KEY;
    const from = process.env.EMAIL_FROM;
    const provider = (process.env.EMAIL_PROVIDER ?? (apiKey ? 'brevo' : 'ses')).toLowerCase();
    if (!from) throw new Error('Email is not configured (EMAIL_FROM missing)');
    if (provider === 'brevo' && !apiKey) throw new Error('Email is not configured (BREVO_API_KEY missing)');
    const resetUrl = new URL((process.env.PASSWORD_RESET_URL ?? 'http://localhost:3001/reset-password').trim());
    resetUrl.searchParams.set('token', token);
    const resetLink = resetUrl.toString();
    const emailTemplate = passwordResetEmail(resetLink);
    const fromName = process.env.EMAIL_FROM_NAME ?? 'SportLK';
    const { subject, textContent, htmlContent } = emailTemplate;

    if (provider === 'ses') {
      this.sesClient ??= new SESv2Client({ region: process.env.AWS_SES_REGION ?? process.env.AWS_REGION ?? 'ap-south-1' });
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
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-key-change-this-before-deploying-000000',
      });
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
      secret: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-key-change-this-before-deploying-000000',
      expiresIn: '30d',
    });
    user.refreshTokenHash = this.digest(refreshToken);
    await this.userRepo.save(user);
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

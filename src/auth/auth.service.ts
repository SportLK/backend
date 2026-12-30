import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { compare, hash } from 'bcryptjs';
import { createHash, randomUUID } from 'node:crypto';
import { Repository } from 'typeorm';
import { jwtSecrets } from '../config/jwt-secrets';
import { User } from '../users/user.entity';
import { UsersService } from '../users/users.service';
import { LoginDto, RegisterDto } from './auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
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

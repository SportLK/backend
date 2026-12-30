import { ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { hash } from 'bcryptjs';
import { Repository } from 'typeorm';
import { User, BaseRole, ActiveWorkspace, AccountStatus } from './user.entity';
import { UpdateProfileDto } from './user.dto';

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(@InjectRepository(User) private readonly users: Repository<User>) {}

  async onModuleInit() {
    const email = process.env.ADMIN_EMAIL?.toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password || await this.findByEmail(email)) return;
    await this.users.save(this.users.create({
      email,
      passwordHash: await hash(password, 12),
      fullName: process.env.ADMIN_NAME ?? 'SportLK Admin',
      baseRole: BaseRole.ADMIN,
      activeWorkspace: ActiveWorkspace.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      bio: null,
      city: null,
      sports: [],
    }));
  }

  findById(id: string) {
    return this.users.findOne({ where: { id } });
  }

  async getProfile(id: string) {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('User not found');
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      displayName: user.fullName || user.displayName || 'Player',
      city: user.city,
      bio: user.bio,
      phoneNumber: user.phoneNumber,
      profileImageUrl: user.profileImageUrl,
      roles: user.roles,
      status: user.status,
      sports: user.sports ?? [],
      activeWorkspace: user.activeWorkspace,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  findByEmail(email: string) {
    return this.users.findOne({ where: { email: email.toLowerCase() } });
  }

  async findForLogin(email: string) {
    return this.users.createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email: email.toLowerCase() })
      .getOne();
  }

  async list() {
    const users = await this.users.find({ order: { createdAt: 'DESC' } });
    return users.map((user) => user.toPrivateJSON());
  }

  async updateProfile(id: string, dto: UpdateProfileDto) {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('User not found');
    if (dto.displayName !== undefined) user.fullName = dto.displayName;
    if (dto.city !== undefined) user.city = dto.city;
    if (dto.bio !== undefined) user.bio = dto.bio;
    if (dto.sports !== undefined) user.sports = dto.sports;
    if (dto.activeWorkspace !== undefined) {
      const permitted =
        dto.activeWorkspace === ActiveWorkspace.PLAYER ||
        (dto.activeWorkspace === ActiveWorkspace.TEAM_MANAGER && user.isTeamManager) ||
        (dto.activeWorkspace === ActiveWorkspace.TOURNAMENT_ORGANIZER && user.isTournamentOrganizer);
      if (!permitted) throw new ForbiddenException('That workspace has not been approved for this account');
      user.activeWorkspace = dto.activeWorkspace === 'TEAM_MANAGER'
        ? ActiveWorkspace.TEAM_MANAGER
        : dto.activeWorkspace === 'TOURNAMENT_ORGANIZER'
        ? ActiveWorkspace.TOURNAMENT_ORGANIZER
        : ActiveWorkspace.PLAYER;
    }
    return this.users.save(user);
  }

  async updateStatus(id: string, status: 'active' | 'suspended' | 'disabled') {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('User not found');
    if (user.baseRole === BaseRole.ADMIN) throw new ForbiddenException('Admin accounts cannot be suspended or disabled here');
    user.status = status;
    if (status !== 'active') user.refreshTokenHash = null;
    return (await this.users.save(user)).toPrivateJSON();
  }
}

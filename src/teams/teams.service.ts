import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { Team, TeamStatus } from '../database/entities/team.entity';
import { TeamMember, TeamMemberRole } from '../database/entities/team-member.entity';
import {
  TeamInvitation,
  InvitationType,
  InvitationStatus,
} from '../database/entities/team-invitation.entity';
import { TeamReport, TeamReportReason, TeamReportStatus } from '../database/entities/team-report.entity';
import { User, BaseRole, ActiveWorkspace } from '../database/entities/user.entity';
import { SportType } from '../database/entities/user-sports-interest.entity';
import { Match, MatchStatus } from '../database/entities/match.entity';
import { TournamentRegistration } from '../database/entities/tournament-registration.entity';
import { TournamentStatus } from '../database/entities/tournament.entity';

import { CreateTeamDto } from './dto/create-team.dto';
import { UpdateTeamDto } from './dto/update-team.dto';
import { AddTeamMemberDto } from './dto/add-team-member.dto';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto';
import { CreateInvitationDto } from './dto/create-invitation.dto';
import { CreateJoinRequestDto } from './dto/create-join-request.dto';
import { SuspendTeamDto } from './dto/suspend-team.dto';
import { CreateTeamReportDto } from './dto/create-team-report.dto';
import { ResolveTeamReportDto } from './dto/resolve-team-report.dto';
import { AuthUser } from '../common/auth.types';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class TeamsService {
  constructor(
    @InjectRepository(Team)
    private readonly teamRepository: Repository<Team>,

    @InjectRepository(TeamMember)
    private readonly memberRepository: Repository<TeamMember>,

    @InjectRepository(TeamInvitation)
    private readonly invitationRepository: Repository<TeamInvitation>,

    @InjectRepository(TeamReport)
    private readonly reportRepository: Repository<TeamReport>,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    private readonly notifications: NotificationsService,
    private readonly dataSource: DataSource,
  ) {}

  // =========================================================================
  // 1. TEAMS MANAGEMENT
  // =========================================================================

  /** Squad contact details are for that team's manager and admins; everyone else sees names. */
  private present(team: Team, viewer?: AuthUser): any {
    const full = Boolean(viewer && (viewer.roles.includes('admin') || String(team.managerId) === String(viewer.id)));
    return {
      ...(full ? team : team.toJSON()),
      ...(team.manager ? { manager: full ? team.manager.toPrivateJSON() : team.manager } : {}),
      ...(team.members ? { members: team.members.map((m) => this.presentMember(m, full)), playersCount: team.members.length } : {}),
    };
  }

  private presentMember(member: TeamMember, full: boolean): any {
    return member.user && full ? { ...member, user: member.user.toPrivateJSON() } : member;
  }

  private presentInvitation(invitation: TeamInvitation): any {
    return { ...invitation, invitedUser: invitation.invitedUser?.toPrivateJSON() };
  }

  async createTeam(dto: CreateTeamDto): Promise<Team> {
    const manager = await this.userRepository.findOne({ where: { id: dto.managerId } });
    if (!manager) {
      throw new NotFoundException(`Manager with ID ${dto.managerId} not found`);
    }

    const existing = await this.teamRepository.findOne({ where: { teamName: dto.teamName } });
    if (existing) {
      throw new ConflictException(`Team with name "${dto.teamName}" already exists`);
    }

    const team = this.teamRepository.create({
      managerId: dto.managerId,
      teamName: dto.teamName,
      sportType: dto.sportType,
      logoUrl: dto.logoUrl,
      teamBio: dto.teamBio,
      primaryLocationCity: dto.primaryLocationCity,
      status: TeamStatus.ACTIVE,
    });

    // One transaction, so a failure cannot leave a team without its captain.
    const savedTeam = await this.dataSource.transaction(async (tx) => {
      const saved = await tx.save(Team, team);
      await tx.save(TeamMember, tx.create(TeamMember, {
        teamId: saved.id,
        userId: manager.id,
        memberRole: TeamMemberRole.CAPTAIN,
        jerseyNumber: 1,
      }));
      return saved;
    });

    return this.findTeamById(savedTeam.id);
  }

  async assertTeamManager(teamId: string, userId: string): Promise<void> {
    const team = await this.teamRepository.findOne({ where: { id: teamId } });
    if (!team) throw new NotFoundException(`Team with ID ${teamId} not found`);
    if (String(team.managerId) !== String(userId)) {
      throw new ForbiddenException('Only this team’s manager can manage its roster and requests');
    }
  }

  async searchRegisteredPlayers(search: string) {
    const term = search.trim();
    if (term.length < 2) return [];

    const players = await this.userRepository.createQueryBuilder('user')
      .select(['user.id', 'user.fullName', 'user.email', 'user.city'])
      .where('user.accountStatus = :status', { status: 'ACTIVE' })
      .andWhere('(user.fullName LIKE :term OR user.email LIKE :term)', { term: `%${term}%` })
      .orderBy('user.fullName', 'ASC')
      .take(20)
      .getMany();
    // Contact emails are included on purpose: only managers and admins can search, to send invitations.
    return players.map(({ id, fullName, email, city }) => ({ id, fullName, displayName: fullName, email, city }));
  }

  async findAllTeams(sportType?: SportType, city?: string, search?: string): Promise<any[]> {
    const query = this.teamRepository
      .createQueryBuilder('team')
      .leftJoinAndSelect('team.manager', 'manager')
      .leftJoinAndSelect('team.members', 'members')
      .leftJoinAndSelect('members.user', 'memberUser')
      .where('team.status = :status', { status: TeamStatus.ACTIVE });

    if (sportType) {
      query.andWhere('team.sportType = :sportType', { sportType });
    }

    if (city) {
      query.andWhere('team.primaryLocationCity LIKE :city', { city: `%${city}%` });
    }

    if (search) {
      query.andWhere('team.teamName LIKE :search', { search: `%${search}%` });
    }

    const teams = await query.getMany();

    return teams.map((t) => this.present(t));
  }

  async findTeamsByManager(managerId: string, viewer?: AuthUser): Promise<any[]> {
    const teams = await this.teamRepository.find({
      where: { managerId },
      relations: ['members', 'members.user'],
      order: { createdAt: 'DESC' },
    });

    return teams.map((t) => this.present(t, viewer));
  }

  async findTeamById(id: string, viewer?: AuthUser): Promise<any> {
    const team = await this.teamRepository.findOne({
      where: { id },
      relations: ['manager', 'members', 'members.user'],
    });

    if (!team) {
      throw new NotFoundException(`Team with ID ${id} not found`);
    }

    return this.present(team, viewer);
  }

  async updateTeam(id: string, dto: UpdateTeamDto): Promise<Team> {
    const team = await this.teamRepository.findOne({ where: { id } });
    if (!team) {
      throw new NotFoundException(`Team with ID ${id} not found`);
    }

    if (dto.teamName && dto.teamName !== team.teamName) {
      const existing = await this.teamRepository.findOne({ where: { teamName: dto.teamName } });
      if (existing) {
        throw new ConflictException(`Team with name "${dto.teamName}" already exists`);
      }
      team.teamName = dto.teamName;
    }

    if (dto.teamBio !== undefined) team.teamBio = dto.teamBio;
    if (dto.primaryLocationCity !== undefined) team.primaryLocationCity = dto.primaryLocationCity;
    if (dto.logoUrl !== undefined) team.logoUrl = dto.logoUrl;
    if (dto.status !== undefined && dto.status !== team.status) {
      if (team.status === TeamStatus.SUSPENDED) {
        throw new ForbiddenException('This team was suspended by an admin. Only an admin can reactivate it');
      }
      team.status = dto.status;
    }

    await this.teamRepository.save(team);
    return this.findTeamById(id);
  }

  // =========================================================================
  // 2. SQUAD & ROSTER MANAGEMENT
  // =========================================================================

  async getTeamMembers(teamId: string, viewer?: AuthUser): Promise<any[]> {
    const team = await this.findTeamById(teamId);
    const full = Boolean(viewer && (viewer.roles.includes('admin') || String(team.managerId) === String(viewer.id)));

    const members = await this.memberRepository.find({
      where: { teamId },
      relations: ['user'],
      order: { joinedAt: 'ASC' },
    });
    return members.map((member) => this.presentMember(member, full));
  }

  async addTeamMember(teamId: string, dto: AddTeamMemberDto): Promise<any> {
    await this.findTeamById(teamId);

    const user = await this.userRepository.findOne({ where: { id: dto.userId } });
    if (!user) {
      throw new NotFoundException(`User with ID ${dto.userId} not found`);
    }

    const existingMember = await this.memberRepository.findOne({
      where: { teamId, userId: dto.userId },
    });

    if (existingMember) {
      throw new ConflictException(`User is already a member of this team`);
    }

    const member = this.memberRepository.create({
      teamId,
      userId: dto.userId,
      memberRole: dto.memberRole || TeamMemberRole.SQUAD_PLAYER,
      jerseyNumber: dto.jerseyNumber,
    });

    const saved = await this.memberRepository.save(member);
    return this.presentMember(
      await this.memberRepository.findOneOrFail({ where: { id: saved.id }, relations: ['user'] }),
      true,
    );
  }

  async updateMemberRole(
    teamId: string,
    memberId: string,
    dto: UpdateMemberRoleDto,
  ): Promise<any> {
    const member = await this.memberRepository.findOne({
      where: { id: memberId, teamId },
      relations: ['user'],
    });

    if (!member) {
      throw new NotFoundException(`Team member not found`);
    }

    if (dto.memberRole !== undefined) member.memberRole = dto.memberRole;
    if (dto.jerseyNumber !== undefined) member.jerseyNumber = dto.jerseyNumber;

    return this.presentMember(await this.memberRepository.save(member), true);
  }

  async removeTeamMember(teamId: string, memberId: string): Promise<{ success: boolean; message: string }> {
    const member = await this.memberRepository.findOne({
      where: { id: memberId, teamId },
    });

    if (!member) {
      throw new NotFoundException(`Team member not found`);
    }

    await this.memberRepository.remove(member);
    return { success: true, message: 'Member removed from team roster' };
  }

  // =========================================================================
  // 3. JOIN REQUESTS (Player -> Team)
  // =========================================================================

  async getJoinRequests(teamId: string): Promise<any[]> {
    await this.findTeamById(teamId);

    const requests = await this.invitationRepository.find({
      where: {
        teamId,
        inviteType: InvitationType.PLAYER_REQUEST_TO_JOIN,
        status: InvitationStatus.PENDING,
      },
      relations: ['invitedUser'],
      order: { createdAt: 'DESC' },
    });
    return requests.map((request) => this.presentInvitation(request));
  }

  async createJoinRequest(teamId: string, dto: CreateJoinRequestDto): Promise<TeamInvitation> {
    const team = await this.findTeamById(teamId);

    const user = await this.userRepository.findOne({ where: { id: dto.userId } });
    if (!user) {
      throw new NotFoundException(`User with ID ${dto.userId} not found`);
    }

    const existingMember = await this.memberRepository.findOne({
      where: { teamId, userId: dto.userId },
    });
    if (existingMember) {
      throw new ConflictException(`User is already a member of this squad`);
    }

    const existingRequest = await this.invitationRepository.findOne({
      where: {
        teamId,
        invitedUserId: dto.userId,
        inviteType: InvitationType.PLAYER_REQUEST_TO_JOIN,
        status: InvitationStatus.PENDING,
      },
    });

    if (existingRequest) {
      throw new ConflictException(`A join request is already pending for this player`);
    }

    const request = this.invitationRepository.create({
      teamId,
      invitedUserId: dto.userId,
      inviteType: InvitationType.PLAYER_REQUEST_TO_JOIN,
      status: InvitationStatus.PENDING,
    });

    const saved = await this.invitationRepository.save(request);
    await this.notifications.create(
      team.managerId,
      'New Join Request',
      `${user.fullName} asked to join ${team.teamName}. Open Teams & Squads to accept or decline.`,
      'SYSTEM',
    ).catch(() => undefined);
    return saved;
  }

  async acceptJoinRequest(
    teamId: string,
    requestId: string,
  ): Promise<{ success: boolean; member: any }> {
    const request = await this.invitationRepository.findOne({
      where: {
        id: requestId,
        teamId,
        inviteType: InvitationType.PLAYER_REQUEST_TO_JOIN,
      },
      relations: ['invitedUser'],
    });

    if (!request) {
      throw new NotFoundException(`Join request not found`);
    }

    if (request.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Join request has already been ${request.status.toLowerCase()}`);
    }

    const newMember = await this.joinSquad(request);

    return { success: true, member: newMember };
  }

  async rejectJoinRequest(
    teamId: string,
    requestId: string,
  ): Promise<{ success: boolean; message: string }> {
    const request = await this.invitationRepository.findOne({
      where: {
        id: requestId,
        teamId,
        inviteType: InvitationType.PLAYER_REQUEST_TO_JOIN,
      },
    });

    if (!request) {
      throw new NotFoundException(`Join request not found`);
    }

    if (request.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Join request has already been ${request.status.toLowerCase()}`);
    }

    request.status = InvitationStatus.REJECTED;
    await this.invitationRepository.save(request);

    return { success: true, message: 'Join request declined' };
  }

  // =========================================================================
  // 4. INVITATIONS (Manager -> Player)
  // =========================================================================

  async getTeamInvitations(teamId: string): Promise<any[]> {
    await this.findTeamById(teamId);

    const invitations = await this.invitationRepository.find({
      where: {
        teamId,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
      },
      relations: ['invitedUser'],
      order: { createdAt: 'DESC' },
    });
    return invitations.map((invitation) => this.presentInvitation(invitation));
  }

  async createInvitation(teamId: string, dto: CreateInvitationDto): Promise<any> {
    const team = await this.findTeamById(teamId);

    const emailCandidate = dto.email?.trim().toLowerCase()
      || (dto.invitedUserId?.includes('@') ? dto.invitedUserId.trim().toLowerCase() : '');

    let user: User | null = null;
    if (emailCandidate) {
      user = await this.userRepository
        .createQueryBuilder('user')
        .where('LOWER(user.email) = :email', { email: emailCandidate })
        .getOne();
    } else if (dto.invitedUserId?.trim()) {
      user = await this.userRepository.findOne({ where: { id: dto.invitedUserId.trim() } });
    }

    if (!user) {
      throw new NotFoundException(
        emailCandidate
          ? `No registered SportLK player found with email "${emailCandidate}"`
          : `User with ID ${dto.invitedUserId} not found`,
      );
    }

    const existingMember = await this.memberRepository.findOne({
      where: { teamId, userId: user.id },
    });
    if (existingMember) {
      throw new ConflictException(`This player is already a joined member of your squad`);
    }

    const pendingInvite = await this.invitationRepository.findOne({
      where: {
        teamId,
        invitedUserId: user.id,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
        status: InvitationStatus.PENDING,
      },
    });

    if (pendingInvite) {
      throw new ConflictException(`An invitation has already been sent to this player`);
    }

    const invitation = this.invitationRepository.create({
      teamId,
      invitedUserId: user.id,
      inviteType: InvitationType.MANAGER_TO_PLAYER,
      status: InvitationStatus.PENDING,
    });

    const saved = await this.invitationRepository.save(invitation);
    await this.notifications.create(
      user.id,
      'Team Invitation Received',
      `You have been invited to join ${team.teamName}. Open Teams & Squads → Invites to accept.`,
      'SYSTEM',
    ).catch(() => undefined);

    return this.presentInvitation(await this.invitationRepository.findOneOrFail({
      where: { id: saved.id },
      relations: ['invitedUser', 'team'],
    }));
  }

  async getMyInvitations(userId: string): Promise<TeamInvitation[]> {
    return this.invitationRepository.find({
      where: {
        invitedUserId: userId,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
        status: InvitationStatus.PENDING,
      },
      relations: ['team', 'team.manager', 'invitedUser'],
      order: { createdAt: 'DESC' },
    });
  }

  async acceptMyInvitation(
    invitationId: string,
    userId: string,
  ): Promise<{ success: boolean; member: any; invitation: TeamInvitation }> {
    const invitation = await this.invitationRepository.findOne({
      where: {
        id: invitationId,
        invitedUserId: userId,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
      },
      relations: ['team', 'invitedUser'],
    });

    if (!invitation) {
      throw new NotFoundException('Team invitation not found');
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Invitation has already been ${invitation.status.toLowerCase()}`);
    }

    const member = await this.joinSquad(invitation);

    if (invitation.team?.managerId) {
      const playerName = invitation.invitedUser?.displayName || invitation.invitedUser?.fullName || 'A player';
      await this.notifications.create(
        invitation.team.managerId,
        'Player Joined Your Squad',
        `${playerName} accepted your invitation and joined ${invitation.team.teamName}. You can now assign their squad role and jersey number.`,
        'SYSTEM',
      ).catch(() => undefined);
    }

    return { success: true, member, invitation };
  }

  /**
   * Adds the player and closes the invitation or request together. A player who already joined
   * another way still has the request closed, instead of it staying pending for ever.
   */
  private async joinSquad(invitation: TeamInvitation): Promise<any> {
    const { teamId, invitedUserId: userId } = invitation;
    const member = await this.dataSource.transaction(async (tx: EntityManager) => {
      const existing = await tx.findOne(TeamMember, { where: { teamId, userId } });
      if (!existing) {
        await tx.save(TeamMember, tx.create(TeamMember, { teamId, userId, memberRole: TeamMemberRole.SQUAD_PLAYER }));
      }
      invitation.status = InvitationStatus.ACCEPTED;
      await tx.update(TeamInvitation, invitation.id, { status: InvitationStatus.ACCEPTED });
      return tx.findOneOrFail(TeamMember, { where: { teamId, userId }, relations: ['user'] });
    });
    return this.presentMember(member, true);
  }

  async declineMyInvitation(
    invitationId: string,
    userId: string,
  ): Promise<{ success: boolean; message: string }> {
    const invitation = await this.invitationRepository.findOne({
      where: {
        id: invitationId,
        invitedUserId: userId,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
      },
    });

    if (!invitation) {
      throw new NotFoundException('Team invitation not found');
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Invitation has already been ${invitation.status.toLowerCase()}`);
    }

    invitation.status = InvitationStatus.REJECTED;
    await this.invitationRepository.save(invitation);

    return { success: true, message: 'Invitation declined' };
  }

  async cancelInvitation(
    teamId: string,
    invitationId: string,
  ): Promise<{ success: boolean; message: string }> {
    const invite = await this.invitationRepository.findOne({
      where: {
        id: invitationId,
        teamId,
        inviteType: InvitationType.MANAGER_TO_PLAYER,
      },
    });

    if (!invite) {
      throw new NotFoundException(`Invitation not found`);
    }

    if (invite.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Invitation has already been ${invite.status.toLowerCase()}`);
    }

    await this.invitationRepository.remove(invite);
    return { success: true, message: 'Invitation cancelled' };
  }

  // =========================================================================
  // 5. ADMIN WORKFLOWS (MEMBER 2 ADMIN DASHBOARD)
  // =========================================================================

  private formatMember(m: TeamMember) {
    const roleMap: Record<string, string> = {
      CAPTAIN: 'Captain',
      VICE_CAPTAIN: 'Vice-Captain',
      FORWARD: 'Forward',
      MIDFIELDER: 'Midfielder',
      DEFENDER: 'Defender',
      GOALKEEPER: 'Goalkeeper',
      SQUAD_PLAYER: 'Squad Player',
    };
    return {
      id: m.id,
      fullName: m.user?.fullName || `Player ${m.userId}`,
      role: roleMap[m.memberRole] || 'Squad Player',
      jerseyNumber: m.jerseyNumber,
      email: m.user?.email || '',
      phoneNumber: m.user?.phoneNumber || '',
      joinedDate: m.joinedAt
        ? new Date(m.joinedAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
        : '',
      status: 'Active',
    };
  }

  async getAdminTeams(params?: {
    sportType?: SportType;
    status?: TeamStatus;
    city?: string;
    search?: string;
  }): Promise<any[]> {
    const query = this.teamRepository
      .createQueryBuilder('team')
      .leftJoinAndSelect('team.manager', 'manager')
      .leftJoinAndSelect('team.members', 'members')
      .leftJoinAndSelect('members.user', 'memberUser')
      .orderBy('team.createdAt', 'DESC');

    if (params?.sportType) {
      query.andWhere('team.sportType = :sportType', { sportType: params.sportType });
    }

    if (params?.status) {
      query.andWhere('team.status = :status', { status: params.status });
    }

    if (params?.city) {
      query.andWhere('team.primaryLocationCity LIKE :city', { city: `%${params.city}%` });
    }

    if (params?.search) {
      query.andWhere(
        '(team.teamName LIKE :search OR manager.fullName LIKE :search OR team.primaryLocationCity LIKE :search)',
        { search: `%${params.search}%` },
      );
    }

    const teams = await query.getMany();
    const matchStats = await this.getMatchStats(teams.map((team) => team.id));

    return teams.map((team) => ({
      id: team.id,
      name: team.teamName,
      location: team.primaryLocationCity || 'Sri Lanka',
      sport: team.sportType
        ? team.sportType.charAt(0) + team.sportType.slice(1).toLowerCase()
        : 'Futsal',
      sportType: team.sportType,
      status: team.status === TeamStatus.SUSPENDED ? 'Suspended' : team.status === TeamStatus.INACTIVE ? 'Inactive' : 'Active',
      statusEnum: team.status,
      membersCount: team.members ? team.members.length : 0,
      matchesPlayed: matchStats.get(team.id)?.matchesPlayed ?? 0,
      winsCount: matchStats.get(team.id)?.winsCount ?? 0,
      bio: team.teamBio || '',
      logoUrl: team.logoUrl || null,
      initials: team.teamName
        ? team.teamName
            .split(' ')
            .map((w) => w[0])
            .join('')
            .toUpperCase()
            .slice(0, 2)
        : 'TM',
      createdAt: team.createdAt
        ? new Date(team.createdAt).toLocaleDateString('en-US', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : '',
      manager: {
        id: team.manager?.id || team.managerId,
        name: team.manager?.fullName || 'Manager',
        email: team.manager?.email || '',
        phone: team.manager?.phoneNumber || '',
        joinedDate: team.manager?.createdAt
          ? new Date(team.manager.createdAt).toLocaleDateString('en-US', {
              month: 'short',
              year: 'numeric',
            })
          : '',
      },
      suspensionDetails:
        team.status === TeamStatus.SUSPENDED
          ? {
              suspendedAt: team.suspendedAt
                ? new Date(team.suspendedAt).toLocaleDateString('en-US', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })
                : '',
              suspendedBy: team.suspendedBy || 'SportLK Admin',
              reason: team.suspensionReason || 'Violation of code of conduct',
              duration: team.suspensionDuration || '30 Days',
              notes: team.suspensionNotes || '',
            }
          : undefined,
      squad: team.members ? team.members.map((m) => this.formatMember(m)) : [],
    }));
  }

  async getAdminTeamDetail(id: string): Promise<any> {
    const team = await this.teamRepository.findOne({
      where: { id },
      relations: ['manager', 'members', 'members.user', 'reports'],
    });

    if (!team) {
      throw new NotFoundException(`Team with ID ${id} not found`);
    }

    const matchStats = await this.getMatchStats([team.id]);

    return {
      id: team.id,
      name: team.teamName,
      location: team.primaryLocationCity || 'Sri Lanka',
      sport: team.sportType
        ? team.sportType.charAt(0) + team.sportType.slice(1).toLowerCase()
        : 'Futsal',
      sportType: team.sportType,
      status: team.status === TeamStatus.SUSPENDED ? 'Suspended' : team.status === TeamStatus.INACTIVE ? 'Inactive' : 'Active',
      statusEnum: team.status,
      membersCount: team.members ? team.members.length : 0,
      matchesPlayed: matchStats.get(team.id)?.matchesPlayed ?? 0,
      winsCount: matchStats.get(team.id)?.winsCount ?? 0,
      bio: team.teamBio || '',
      logoUrl: team.logoUrl || null,
      initials: team.teamName
        ? team.teamName
            .split(' ')
            .map((w) => w[0])
            .join('')
            .toUpperCase()
            .slice(0, 2)
        : 'TM',
      createdAt: team.createdAt
        ? new Date(team.createdAt).toLocaleDateString('en-US', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : '',
      manager: {
        id: team.manager?.id || team.managerId,
        name: team.manager?.fullName || 'Manager',
        email: team.manager?.email || '',
        phone: team.manager?.phoneNumber || '',
        joinedDate: team.manager?.createdAt
          ? new Date(team.manager.createdAt).toLocaleDateString('en-US', {
              month: 'short',
              year: 'numeric',
            })
          : '',
      },
      suspensionDetails:
        team.status === TeamStatus.SUSPENDED
          ? {
              suspendedAt: team.suspendedAt
                ? new Date(team.suspendedAt).toLocaleDateString('en-US', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })
                : '',
              suspendedBy: team.suspendedBy || 'SportLK Admin',
              reason: team.suspensionReason || 'Violation of code of conduct',
              duration: team.suspensionDuration || '30 Days',
              notes: team.suspensionNotes || '',
            }
          : undefined,
      squad: team.members ? team.members.map((m) => this.formatMember(m)) : [],
    };
  }

  private async getMatchStats(teamIds: string[]) {
    const result = new Map<string, { matchesPlayed: number; winsCount: number }>();
    if (!teamIds.length) return result;
    const placeholders = teamIds.map(() => '?').join(', ');
    const rows = await this.dataSource.query(
      `SELECT t.id AS teamId,
              COUNT(DISTINCT m.id) AS matchesPlayed,
              COUNT(DISTINCT CASE WHEN m.winner_team_id = t.id THEN m.id END) AS winsCount
       FROM teams t
       LEFT JOIN matches m ON m.home_team_id = t.id OR m.away_team_id = t.id
       WHERE t.id IN (${placeholders})
       GROUP BY t.id`,
      teamIds,
    );
    for (const row of rows) result.set(String(row.teamId), {
      matchesPlayed: Number(row.matchesPlayed),
      winsCount: Number(row.winsCount),
    });
    return result;
  }

  async suspendTeam(id: string, dto: SuspendTeamDto): Promise<any> {
    const team = await this.teamRepository.findOne({ where: { id } });
    if (!team) {
      throw new NotFoundException(`Team with ID ${id} not found`);
    }

    team.status = TeamStatus.SUSPENDED;
    team.suspensionReason = dto.reason;
    team.suspensionDuration = dto.duration || '30 Days';
    team.suspensionNotes = dto.notes || '';
    team.suspendedAt = new Date();
    team.suspendedBy = dto.adminName || 'SportLK Admin';

    await this.teamRepository.save(team);
    return this.getAdminTeamDetail(id);
  }

  async reactivateTeam(id: string): Promise<any> {
    const team = await this.teamRepository.findOne({ where: { id } });
    if (!team) {
      throw new NotFoundException(`Team with ID ${id} not found`);
    }

    team.status = TeamStatus.ACTIVE;
    team.suspensionReason = null as any;
    team.suspensionDuration = null as any;
    team.suspensionNotes = null as any;
    team.suspendedAt = null as any;
    team.suspendedBy = null as any;

    await this.teamRepository.save(team);
    return this.getAdminTeamDetail(id);
  }

  /**
   * Removes a team with its squad, invitations, registrations and fixtures not yet played.
   * A team with results, or one in a running tournament, is refused: deleting it would take
   * the opponents' results or break the bracket. An admin can suspend it instead.
   */
  async deleteTeam(id: string): Promise<{ success: boolean; message: string }> {
    const { team, organizers } = await this.dataSource.transaction(async (tx) => {
      const team = await tx.findOne(Team, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!team) throw new NotFoundException(`Team with ID ${id} not found`);

      const started = In([MatchStatus.LIVE, MatchStatus.COMPLETED]);
      if (await tx.exists(Match, { where: [{ homeTeamId: id, matchStatus: started }, { awayTeamId: id, matchStatus: started }] })) {
        throw new ConflictException('This team has match results, which also belong to its opponents. Suspend the team instead');
      }

      const entries = await tx.find(TournamentRegistration, { where: { teamId: id }, relations: ['tournament'] });
      const running = entries.find((entry) => entry.tournament.tournamentStatus === TournamentStatus.ONGOING);
      if (running) {
        throw new ConflictException(`This team is playing in "${running.tournament.tournamentName}". Suspend the team instead`);
      }

      const unplayed = Not(started);
      await tx.delete(Match, { homeTeamId: id, matchStatus: unplayed });
      await tx.delete(Match, { awayTeamId: id, matchStatus: unplayed });
      await tx.delete(Team, id);
      const open = entries.filter((entry) =>
        [TournamentStatus.OPEN_FOR_REGISTRATION, TournamentStatus.REGISTRATION_CLOSED].includes(entry.tournament.tournamentStatus));
      return { team, organizers: open.map((entry) => entry.tournament) };
    });

    // A notification failure must not undo or hide a completed deletion.
    await Promise.all([
      this.notifications.create(team.managerId, 'Team removed', `An admin removed your team "${team.teamName}" from SportLK.`, 'SYSTEM'),
      ...organizers.map((tournament) => this.notifications.create(
        tournament.organizerId,
        'Team removed from your tournament',
        `"${team.teamName}" was removed from SportLK by an admin and no longer takes part in "${tournament.tournamentName}".`,
        'SYSTEM',
      )),
    ].map((sent) => sent.catch(() => undefined)));
    return { success: true, message: `Team "${team.teamName}" deleted` };
  }

  async getTeamReports(status?: TeamReportStatus): Promise<any[]> {
    const query = this.reportRepository
      .createQueryBuilder('report')
      .leftJoinAndSelect('report.team', 'team')
      .leftJoinAndSelect('report.reporter', 'reporter')
      .orderBy('report.createdAt', 'DESC');

    if (status) {
      query.andWhere('report.status = :status', { status });
    }

    const reports = await query.getMany();

    const reasonFormatMap: Record<string, string> = {
      MISLEADING_INFORMATION: 'Misleading information',
      ROSTER_ELIGIBILITY_DISPUTE: 'Roster eligibility dispute',
      UNSPORTSMANLIKE_CONDUCT: 'Unsportsmanlike conduct',
      INACTIVE_FORFEIT: 'Inactive / Forfeit',
      HARASSMENT: 'Harassment',
      OTHER: 'Other Concern',
    };

    const statusFormatMap: Record<string, string> = {
      OPEN: 'Open',
      IN_REVIEW: 'In Review',
      RESOLVED: 'Resolved',
      DISMISSED: 'Dismissed',
    };

    return reports.map((r) => ({
      id: r.id,
      reportNumber: r.reportNumber,
      teamId: r.teamId,
      teamName: r.team?.teamName || `Team #${r.teamId}`,
      reportedBy: r.reporter?.fullName || `User #${r.reporterId}`,
      reporterRole: r.reporter?.isTeamManager ? 'Team Manager' : 'Player',
      reason: reasonFormatMap[r.reason] || r.reason,
      reasonEnum: r.reason,
      details: r.details,
      receivedDate: r.createdAt
        ? new Date(r.createdAt).toLocaleDateString('en-US', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : 'Recent',
      status: statusFormatMap[r.status] || r.status,
      statusEnum: r.status,
      severity: r.severity || 'Medium',
      resolutionNotes: r.resolutionNotes,
    }));
  }

  async createTeamReport(dto: CreateTeamReportDto): Promise<TeamReport> {
    const team = await this.teamRepository.findOne({ where: { id: dto.teamId } });
    if (!team) {
      throw new NotFoundException(`Team with ID ${dto.teamId} not found`);
    }

    // Counting rows gave two simultaneous reports the same number, and failed after any deletion.
    const reportNumber = `TR-${randomUUID().slice(0, 8).toUpperCase()}`;

    const report = this.reportRepository.create({
      reportNumber,
      teamId: dto.teamId,
      reporterId: dto.reporterId,
      reason: dto.reason,
      details: dto.details,
      severity: dto.severity || 'Medium',
      status: TeamReportStatus.OPEN,
    });

    return this.reportRepository.save(report);
  }

  async resolveTeamReport(id: string, dto: ResolveTeamReportDto, adminName?: string): Promise<any> {
    const report = await this.reportRepository.findOne({ where: { id }, relations: ['team'] });
    if (!report) {
      throw new NotFoundException(`Team report with ID ${id} not found`);
    }

    report.status = dto.status;
    if (dto.resolutionNotes !== undefined) report.resolutionNotes = dto.resolutionNotes;
    if (dto.handledByAdminId !== undefined) report.handledByAdminId = dto.handledByAdminId;

    await this.reportRepository.save(report);

    if (dto.suspendTeam && report.teamId) {
      await this.suspendTeam(report.teamId, {
        reason: dto.suspensionReason || report.reason,
        duration: dto.suspensionDuration || '30 Days',
        notes: dto.resolutionNotes || 'Suspended via report resolution',
        adminName,
      });
    }

    return this.getTeamReports();
  }

  async getTeamAnalytics(): Promise<any> {
    const totalTeams = await this.teamRepository.count();
    const activeTeams = await this.teamRepository.count({ where: { status: TeamStatus.ACTIVE } });
    const suspendedTeams = await this.teamRepository.count({
      where: { status: TeamStatus.SUSPENDED },
    });
    const totalMembers = await this.memberRepository.count();
    const totalReports = await this.reportRepository.count();
    const openReports = await this.reportRepository.count({
      where: { status: TeamReportStatus.OPEN },
    });

    const avgSquadSize = totalTeams > 0 ? (totalMembers / totalTeams).toFixed(1) : '0';

    return {
      totalTeams,
      activeTeams,
      suspendedTeams,
      totalMembers,
      avgSquadSize,
      complianceRate: totalTeams > 0 ? Math.round((activeTeams / totalTeams) * 100) : 100,
      totalReports,
      openReports,
    };
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import {
  Tournament,
  TournamentFormat,
  TournamentStatus,
} from '../database/entities/tournament.entity';
import {
  TournamentRegistration,
  RegistrationStatus,
} from '../database/entities/tournament-registration.entity';
import { TournamentBracket } from '../database/entities/tournament-bracket.entity';
import {
  TournamentReport,
  TournamentReportStatus,
} from '../database/entities/tournament-report.entity';
import { Match, MatchStatus } from '../database/entities/match.entity';
import { Team, TeamStatus } from '../database/entities/team.entity';
import { Venue } from '../database/entities/venue.entity';
import { User } from '../database/entities/user.entity';
import { AuthUser } from '../common/auth.types';
import { TournamentProgressionService } from './bracket/tournament-progression.service';
import {
  groupRoundName,
  knockoutPairings,
  knockoutRoundNames,
  MIN_GROUP_STAGE_TEAMS,
  roundRobinRounds,
  shuffle,
  splitIntoGroups,
} from './bracket/bracket-engine';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateTournamentDto,
  UpdateTournamentDto,
  QueryTournamentsDto,
  RegisterTeamDto,
  UpdateRegistrationStatusDto,
  GenerateBracketDto,
  CreateTournamentReportDto,
  ResolveTournamentReportDto,
} from './dto';

/** Which lifecycle changes an organizer may make. Finished and cancelled events stay that way. */
const STATUS_CHANGES: Record<TournamentStatus, TournamentStatus[]> = {
  [TournamentStatus.DRAFT]: [TournamentStatus.OPEN_FOR_REGISTRATION, TournamentStatus.CANCELLED],
  [TournamentStatus.OPEN_FOR_REGISTRATION]: [
    TournamentStatus.DRAFT, TournamentStatus.REGISTRATION_CLOSED, TournamentStatus.ONGOING, TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.REGISTRATION_CLOSED]: [
    TournamentStatus.OPEN_FOR_REGISTRATION, TournamentStatus.ONGOING, TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.ONGOING]: [TournamentStatus.COMPLETED, TournamentStatus.CANCELLED],
  [TournamentStatus.COMPLETED]: [],
  [TournamentStatus.CANCELLED]: [],
};

const readable = (value: string) => value.toLowerCase().replace(/_/g, ' ');
const sameId = (a: unknown, b: unknown) => String(a) === String(b);

/** Registration closes at the end of the deadline day in Sri Lanka, wherever the server runs. */
const todayInSriLanka = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);

type TournamentRules = Pick<
  Tournament,
  'minParticipatingTeams' | 'maxParticipatingTeams' | 'tournamentFormat' | 'startDate' | 'endDate' | 'registrationDeadline'
>;

@Injectable()
export class TournamentsService {
  constructor(
    @InjectRepository(Tournament)
    private readonly tournamentRepo: Repository<Tournament>,
    @InjectRepository(TournamentRegistration)
    private readonly registrationRepo: Repository<TournamentRegistration>,
    @InjectRepository(TournamentBracket)
    private readonly bracketRepo: Repository<TournamentBracket>,
    @InjectRepository(TournamentReport)
    private readonly reportRepo: Repository<TournamentReport>,
    @InjectRepository(Match)
    private readonly matchRepo: Repository<Match>,
    @InjectRepository(Team)
    private readonly teamRepo: Repository<Team>,
    @InjectRepository(Venue)
    private readonly venueRepo: Repository<Venue>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly notifications: NotificationsService,
    private readonly progression: TournamentProgressionService,
    private readonly dataSource: DataSource,
  ) {}

  // =========================================================================
  // 1. TOURNAMENT CRUD & SEARCH
  // =========================================================================

  private assertValidRules(rules: TournamentRules) {
    if (rules.minParticipatingTeams > rules.maxParticipatingTeams) {
      throw new BadRequestException('Minimum teams cannot be more than maximum teams');
    }
    if (rules.endDate < rules.startDate) {
      throw new BadRequestException('The end date cannot be before the start date');
    }
    if (rules.registrationDeadline && rules.registrationDeadline > rules.startDate) {
      throw new BadRequestException('The registration deadline cannot be after the start date');
    }
    if (rules.tournamentFormat === TournamentFormat.GROUP_AND_KNOCKOUT && rules.maxParticipatingTeams < MIN_GROUP_STAGE_TEAMS) {
      throw new BadRequestException(`A group and knockout tournament needs room for at least ${MIN_GROUP_STAGE_TEAMS} teams`);
    }
  }

  private minimumTeams(tournament: Pick<Tournament, 'tournamentFormat' | 'minParticipatingTeams'>): number {
    const formatMinimum = tournament.tournamentFormat === TournamentFormat.GROUP_AND_KNOCKOUT ? MIN_GROUP_STAGE_TEAMS : 2;
    return Math.max(formatMinimum, tournament.minParticipatingTeams || 2);
  }

  async createTournament(organizerId: string, dto: CreateTournamentDto) {
    this.assertValidRules({
      minParticipatingTeams: dto.minParticipatingTeams ?? 2,
      maxParticipatingTeams: dto.maxParticipatingTeams ?? 16,
      tournamentFormat: dto.tournamentFormat ?? TournamentFormat.KNOCKOUT_SINGLE,
      startDate: dto.startDate,
      endDate: dto.endDate,
      registrationDeadline: dto.registrationDeadline ?? null,
    });
    if (dto.venueId) {
      const venue = await this.venueRepo.findOne({ where: { id: dto.venueId } });
      if (!venue) {
        throw new NotFoundException(`Venue with ID ${dto.venueId} not found`);
      }
    }

    const tournament = this.tournamentRepo.create({
      ...dto,
      organizerId,
      tournamentStatus: TournamentStatus.OPEN_FOR_REGISTRATION,
    });

    const saved = await this.tournamentRepo.save(tournament);
    return this.findOne(saved.id);
  }

  async findAll(query: QueryTournamentsDto) {
    const qb = this.tournamentRepo
      .createQueryBuilder('tournament')
      .leftJoinAndSelect('tournament.organizer', 'organizer')
      .leftJoinAndSelect('tournament.venue', 'venue')
      .loadRelationCountAndMap(
        'tournament.confirmedTeamsCount',
        'tournament.registrations',
        'reg',
        (qb) => qb.where('reg.registration_status = :status', { status: RegistrationStatus.CONFIRMED }),
      );

    if (query.sportType) {
      qb.andWhere('tournament.sportType = :sportType', { sportType: query.sportType });
    }
    if (query.status) {
      qb.andWhere('tournament.tournamentStatus = :status', { status: query.status });
    }
    if (query.format) {
      qb.andWhere('tournament.tournamentFormat = :format', { format: query.format });
    }
    if (query.city) {
      qb.andWhere('tournament.city LIKE :city', { city: `%${query.city}%` });
    }
    if (query.venueId) {
      qb.andWhere('tournament.venueId = :venueId', { venueId: query.venueId });
    }
    if (query.organizerId) {
      qb.andWhere('tournament.organizerId = :organizerId', { organizerId: query.organizerId });
    }
    if (query.search) {
      qb.andWhere(
        `(tournament.tournamentName LIKE :search OR tournament.description LIKE :search
          OR tournament.city LIKE :search OR venue.venueName LIKE :search OR venue.city LIKE :search)`,
        { search: `%${query.search}%` },
      );
    }

    qb.orderBy('tournament.createdAt', 'DESC');
    return qb.getMany();
  }

  /**
   * Each list is loaded on its own. Joining them multiplied the rows (teams x matches x brackets)
   * and repeated every uploaded receipt in each one.
   */
  async findOne(id: string) {
    const tournament = await this.tournamentRepo.findOne({
      where: { id },
      relations: ['organizer', 'venue', 'venue.facilities'],
    });
    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${id} not found`);
    }

    const [registrations, matches, brackets] = await Promise.all([
      this.registrationSummaries([id]),
      this.getSchedules(id),
      this.bracketRepo.find({
        where: { tournamentId: id },
        relations: ['team1', 'team2', 'winner', 'match'],
        order: { roundNumber: 'ASC', matchSequenceInRound: 'ASC' },
      }),
    ]);
    return Object.assign(tournament, { registrations, matches, brackets });
  }

  /** Registrations without the uploaded receipt, which can be several megabytes each. */
  private async registrationSummaries(tournamentIds: string[]) {
    if (!tournamentIds.length) return [];
    const { entities, raw } = await this.registrationRepo
      .createQueryBuilder('reg')
      .select([
        'reg.id', 'reg.tournamentId', 'reg.teamId', 'reg.registrationStatus', 'reg.receiptUploadedAt', 'reg.registeredAt',
      ])
      .addSelect('reg.receipt_image_url IS NOT NULL', 'has_receipt')
      .leftJoinAndSelect('reg.team', 'team')
      .where('reg.tournament_id IN (:...tournamentIds)', { tournamentIds })
      .orderBy('reg.registered_at', 'ASC')
      .getRawAndEntities();
    return entities.map((entity, i) => Object.assign(entity, { hasReceipt: Boolean(Number(raw[i].has_receipt)) }));
  }

  async updateTournament(id: string, userId: string, dto: UpdateTournamentDto, isAdmin = false) {
    const tournament = await this.tournamentRepo.findOne({ where: { id } });
    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${id} not found`);
    }

    const isOwner = String(tournament.organizerId) === String(userId);
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('Only the tournament organizer can update this tournament');
    }

    // Admins who do not own the tournament may only suspend (CANCELLED) the event.
    // All lifecycle status transitions (start/ONGOING, close registration, complete) belong to the organizer.
    if (!isOwner && isAdmin) {
      if (dto.tournamentStatus !== TournamentStatus.CANCELLED) {
        throw new ForbiddenException(
          'Admins can only suspend an event. Only the tournament organizer can change tournament status.',
        );
      }
      tournament.tournamentStatus = TournamentStatus.CANCELLED;
      return this.tournamentRepo.save(tournament);
    }

    const previousStatus = tournament.tournamentStatus;
    const { tournamentStatus: nextStatus, ...fields } = dto;

    if (nextStatus && nextStatus !== previousStatus && !STATUS_CHANGES[previousStatus].includes(nextStatus)) {
      throw new BadRequestException(
        `A tournament that is ${readable(previousStatus)} cannot be changed to ${readable(nextStatus)}`,
      );
    }

    if (dto.venueId && !sameId(dto.venueId, tournament.venueId)) {
      const venue = await this.venueRepo.findOne({ where: { id: dto.venueId } });
      if (!venue) {
        throw new NotFoundException(`Venue with ID ${dto.venueId} not found`);
      }
    }

    // Leave out fields the request did not send, so they keep their current value in memory too.
    const changes = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (Object.keys(changes).length) {
      if (
        (dto.sportType && dto.sportType !== tournament.sportType) ||
        (dto.tournamentFormat && dto.tournamentFormat !== tournament.tournamentFormat)
      ) {
        await this.assertRulesNotInUse(id, Boolean(dto.sportType && dto.sportType !== tournament.sportType));
      }
      Object.assign(tournament, changes);
      this.assertValidRules(tournament);
    }

    const isStartingNow = nextStatus === TournamentStatus.ONGOING && previousStatus !== TournamentStatus.ONGOING;
    if (isStartingNow) {
      const confirmed = await this.registrationRepo.count({
        where: { tournamentId: id, registrationStatus: RegistrationStatus.CONFIRMED },
      });
      const minRequired = this.minimumTeams(tournament);
      if (confirmed < minRequired) {
        throw new BadRequestException(
          `Cannot start tournament yet: at least ${minRequired} confirmed teams are required (${confirmed} confirmed).`,
        );
      }
    }

    await this.progression.withTournament(id, async (manager) => {
      if (Object.keys(changes).length) await manager.update(Tournament, id, changes);
      if (isStartingNow && (await manager.count(Match, { where: { tournamentId: id } })) === 0) {
        await this.buildBracket(manager, tournament, {});
      } else if (nextStatus && nextStatus !== previousStatus) {
        tournament.tournamentStatus = nextStatus;
        await manager.update(Tournament, id, { tournamentStatus: nextStatus });
      }
    });

    if (isStartingNow) {
      await this.notifyConfirmedManagers(
        id,
        'Tournament Started!',
        `"${tournament.tournamentName}" is now underway! Check fixtures for match times and live scoring.`,
      );
    }
    if (nextStatus === TournamentStatus.COMPLETED && previousStatus !== TournamentStatus.COMPLETED) {
      await this.notifyConfirmedManagers(
        id,
        'Tournament Concluded',
        `"${tournament.tournamentName}" has finished! View completed match results and standings in SportLK.`,
      );
    }

    return this.findOne(id);
  }

  private async assertRulesNotInUse(tournamentId: string, sportChanged: boolean) {
    if (await this.matchRepo.count({ where: { tournamentId } })) {
      throw new BadRequestException('The sport and format cannot be changed once fixtures exist');
    }
    if (sportChanged && (await this.registrationRepo.count({ where: { tournamentId } }))) {
      throw new BadRequestException('The sport cannot be changed once teams have registered');
    }
  }

  private async notifyConfirmedManagers(tournamentId: string, title: string, body: string) {
    const teams = await this.teamRepo
      .createQueryBuilder('team')
      .innerJoin(TournamentRegistration, 'reg', 'reg.team_id = team.id')
      .where('reg.tournament_id = :tournamentId', { tournamentId })
      .andWhere('reg.registration_status = :status', { status: RegistrationStatus.CONFIRMED })
      .getMany();
    const managerIds = [...new Set(teams.map((team) => String(team.managerId)))];
    await Promise.all(
      managerIds.map((managerId) => this.notifications.create(managerId, title, body, 'SYSTEM').catch(() => undefined)),
    );
  }

  async suspendTournament(id: string, requestedStatus?: TournamentStatus) {
    if (requestedStatus !== undefined && requestedStatus !== TournamentStatus.CANCELLED) {
      throw new ForbiddenException(
        'Admins can only suspend an event. Only the tournament organizer can change tournament status.',
      );
    }

    const tournament = await this.tournamentRepo.findOne({ where: { id } });
    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${id} not found`);
    }

    tournament.tournamentStatus = TournamentStatus.CANCELLED;
    return this.tournamentRepo.save(tournament);
  }

  async deleteTournament(id: string, userId: string, isAdmin = false) {
    const tournament = await this.tournamentRepo.findOne({ where: { id } });
    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${id} not found`);
    }

    if (!isAdmin && !sameId(tournament.organizerId, userId)) {
      throw new ForbiddenException('Only the organizer or an admin can delete this tournament');
    }

    await this.dataSource.transaction(async (manager) => {
      // Results stay as match history; fixtures that will now never be played would otherwise
      // be left in every schedule with no tournament.
      await manager.delete(Match, { tournamentId: id, matchStatus: Not(MatchStatus.COMPLETED) });
      await manager.remove(Tournament, tournament);
    });
    return { success: true, message: `Tournament ${id} deleted successfully` };
  }

  // =========================================================================
  // 2. ORGANIZER WORKSPACE
  // =========================================================================

  async getOrganizerWorkspace(organizerId: string) {
    const tournaments = await this.tournamentRepo.find({
      where: { organizerId },
      relations: ['venue'],
      order: { createdAt: 'DESC' },
    });
    const registrations = await this.registrationSummaries(tournaments.map((t) => t.id));
    for (const tournament of tournaments) {
      tournament.registrations = registrations.filter((reg) => sameId(reg.tournamentId, tournament.id));
    }

    const total = tournaments.length;
    const ongoing = tournaments.filter((t) => t.tournamentStatus === TournamentStatus.ONGOING).length;
    const open = tournaments.filter((t) => t.tournamentStatus === TournamentStatus.OPEN_FOR_REGISTRATION).length;
    const completed = tournaments.filter((t) => t.tournamentStatus === TournamentStatus.COMPLETED).length;

    const totalRegistrations = tournaments.reduce((acc, t) => acc + (t.registrations?.length || 0), 0);

    return {
      stats: {
        totalTournaments: total,
        ongoingTournaments: ongoing,
        openTournaments: open,
        completedTournaments: completed,
        totalRegistrations,
      },
      tournaments,
    };
  }

  // =========================================================================
  // 3. TEAM REGISTRATIONS
  // =========================================================================

  async registerTeam(tournamentId: string, teamManagerId: string, dto: RegisterTeamDto) {
    const tournament = await this.tournamentRepo.findOne({ where: { id: tournamentId } });

    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${tournamentId} not found`);
    }

    if (tournament.tournamentStatus !== TournamentStatus.OPEN_FOR_REGISTRATION) {
      throw new BadRequestException('This tournament is currently not open for registration');
    }

    if (tournament.registrationDeadline && tournament.registrationDeadline < todayInSriLanka()) {
      throw new BadRequestException(`Registration closed on ${tournament.registrationDeadline}`);
    }

    const team = await this.teamRepo.findOne({ where: { id: dto.teamId } });
    if (!team) {
      throw new NotFoundException(`Team with ID ${dto.teamId} not found`);
    }

    if (!sameId(team.managerId, teamManagerId)) {
      throw new ForbiddenException('You can only register a team that you manage');
    }

    if (team.status !== TeamStatus.ACTIVE) {
      throw new ForbiddenException(`A team that is ${readable(team.status)} cannot register for tournaments`);
    }

    // Check if team sport matches tournament sport
    if (team.sportType && tournament.sportType && team.sportType !== tournament.sportType) {
      throw new BadRequestException(
        `Team sport (${team.sportType}) does not match tournament sport (${tournament.sportType})`,
      );
    }

    const receiptUrl = dto.receiptImageUrl?.trim() || null;
    const paymentReference = dto.paymentReference?.trim() || null;
    const entryFee = Number(tournament.registrationFee || 0);

    if (entryFee > 0 && !receiptUrl) {
      throw new BadRequestException(
        `Entry fee is LKR ${entryFee.toLocaleString()}. Please upload your payment receipt before registering.`,
      );
    }

    const existingReg = await this.registrationRepo.findOne({
      where: { tournamentId, teamId: dto.teamId },
    });

    if (existingReg) {
      if (existingReg.registrationStatus === RegistrationStatus.DISQUALIFIED) {
        throw new BadRequestException('This team was disqualified from this tournament');
      }
      if (receiptUrl) {
        existingReg.receiptImageUrl = receiptUrl;
        existingReg.paymentReference = paymentReference;
        existingReg.receiptUploadedAt = new Date();
      }
      if (existingReg.registrationStatus !== RegistrationStatus.CONFIRMED && !receiptUrl && entryFee === 0) {
        existingReg.registrationStatus = RegistrationStatus.CONFIRMED;
      }
      return this.registrationRepo.save(existingReg);
    }

    const initialStatus = receiptUrl || entryFee > 0
      ? RegistrationStatus.PAYMENT_PENDING
      : RegistrationStatus.CONFIRMED;

    const reg = this.registrationRepo.create({
      tournamentId,
      teamId: dto.teamId,
      receiptImageUrl: receiptUrl,
      paymentReference,
      receiptUploadedAt: receiptUrl ? new Date() : null,
      registrationStatus: initialStatus,
    });

    const savedReg = await this.progression.withTournament(tournamentId, async (manager) => {
      await this.assertHasRoom(manager, tournament);
      return manager.save(TournamentRegistration, reg);
    });

    // Notify the organizer about new registration
    await this.notifications.create(
      tournament.organizerId,
      receiptUrl ? 'New Team Registration & Receipt' : 'New Team Registration',
      receiptUrl
        ? `Team "${team.teamName}" registered for "${tournament.tournamentName}" with a payment receipt awaiting verification.`
        : `Team "${team.teamName}" has registered for your tournament "${tournament.tournamentName}".`,
      'SYSTEM',
    ).catch(() => undefined);

    return savedReg;
  }

  async getManagerRegistrations(managerId: string) {
    return this.registrationRepo
      .createQueryBuilder('reg')
      .innerJoinAndSelect('reg.team', 'team')
      .leftJoinAndSelect('reg.tournament', 'tournament')
      .leftJoinAndSelect('tournament.venue', 'venue')
      .where('team.managerId = :managerId', { managerId })
      .orderBy('reg.registeredAt', 'DESC')
      .getMany();
  }

  private async assertHasRoom(manager: EntityManager, tournament: Tournament) {
    const confirmed = await manager.count(TournamentRegistration, {
      where: { tournamentId: tournament.id, registrationStatus: RegistrationStatus.CONFIRMED },
    });
    if (confirmed >= tournament.maxParticipatingTeams) {
      throw new BadRequestException('This tournament has already reached its maximum team capacity');
    }
  }

  /** Everyone can see who registered; receipts and contacts are for the organizer, an admin and that team's manager. */
  async listRegistrations(tournamentId: string, viewer?: AuthUser) {
    const tournament = await this.tournamentRepo.findOne({ where: { id: tournamentId }, select: ['id', 'organizerId'] });
    if (!tournament) throw new NotFoundException(`Tournament with ID ${tournamentId} not found`);
    if (!viewer) return this.registrationSummaries([tournamentId]);

    const seesAll = viewer.roles.includes('admin') || sameId(tournament.organizerId, viewer.id);
    const summaries = await this.registrationSummaries([tournamentId]);
    const visible = summaries.filter((reg) => seesAll || sameId(reg.team?.managerId, viewer.id));
    if (!visible.length) return summaries;

    const detailed = await this.registrationRepo.find({
      where: { id: In(visible.map((reg) => reg.id)) },
      relations: ['team', 'team.manager'],
    });
    const byId = new Map(detailed.map((reg) => [String(reg.id), reg]));
    return summaries.map((summary) => {
      const reg = byId.get(String(summary.id));
      if (!reg) return summary;
      return {
        ...reg,
        hasReceipt: summary.hasReceipt,
        team: { ...reg.team.toJSON(), manager: reg.team.manager?.toPrivateJSON() },
      };
    });
  }

  async updateRegistrationStatus(
    tournamentId: string,
    registrationId: string,
    userId: string,
    dto: UpdateRegistrationStatusDto,
    isAdmin = false,
  ) {
    const tournament = await this.tournamentRepo.findOne({ where: { id: tournamentId } });
    if (!tournament) {
      throw new NotFoundException(`Tournament with ID ${tournamentId} not found`);
    }

    if (!isAdmin && !sameId(tournament.organizerId, userId)) {
      throw new ForbiddenException('Only the organizer or an admin can manage registrations');
    }

    const reg = await this.registrationRepo.findOne({
      where: { id: registrationId, tournamentId },
      relations: ['team'],
    });

    if (!reg) {
      throw new NotFoundException(`Registration with ID ${registrationId} not found`);
    }

    const updated = await this.progression.withTournament(tournamentId, async (manager) => {
      if (dto.status === RegistrationStatus.CONFIRMED && reg.registrationStatus !== RegistrationStatus.CONFIRMED) {
        await this.assertHasRoom(manager, tournament);
      }
      reg.registrationStatus = dto.status;
      return manager.save(TournamentRegistration, reg);
    });

    // Notify team manager
    if (reg.team?.managerId) {
      await this.notifications.create(
        reg.team.managerId,
        'Tournament Registration Update',
        `Your registration for "${tournament.tournamentName}" is now ${readable(dto.status)}.`,
        'SYSTEM',
      ).catch(() => undefined);
    }

    return updated;
  }

  // =========================================================================
  // 4. BRACKET GENERATION & FORMAT ENGINE
  // =========================================================================

  async generateBracket(
    tournamentId: string,
    userId: string,
    dto: GenerateBracketDto,
    isAdmin = false,
  ) {
    return this.progression.withTournament(tournamentId, async (manager, tournament) => {
      if (!isAdmin && !sameId(tournament.organizerId, userId)) {
        throw new ForbiddenException('Only the tournament organizer or admin can generate brackets');
      }
      if ([TournamentStatus.COMPLETED, TournamentStatus.CANCELLED].includes(tournament.tournamentStatus)) {
        throw new BadRequestException(`Fixtures cannot be generated for a tournament that is ${readable(tournament.tournamentStatus)}`);
      }
      if (dto.venueId && !(await manager.exists(Venue, { where: { id: dto.venueId } }))) {
        throw new NotFoundException(`Venue with ID ${dto.venueId} not found`);
      }
      return this.buildBracket(manager, tournament, dto);
    });
  }

  /** Replaces the fixtures and marks the tournament as started. Runs inside the caller's transaction. */
  private async buildBracket(manager: EntityManager, tournament: Tournament, dto: GenerateBracketDto) {
    const tournamentId = tournament.id;
    const started = await manager.count(Match, {
      where: { tournamentId, matchStatus: Not(In([MatchStatus.SCHEDULED, MatchStatus.POSTPONED])) },
    });
    if (started) {
      throw new ConflictException('Fixtures cannot be regenerated after a match has started, because its result would be lost');
    }

    const confirmed = await manager.find(TournamentRegistration, {
      select: { id: true, teamId: true },
      where: { tournamentId, registrationStatus: RegistrationStatus.CONFIRMED },
      order: { registeredAt: 'ASC' },
    });
    const minRequired = this.minimumTeams(tournament);
    if (confirmed.length < minRequired) {
      throw new BadRequestException(
        `Tournament requires at least ${minRequired} confirmed teams to generate brackets. Current confirmed: ${confirmed.length}`,
      );
    }

    const registered = confirmed.map((reg) => String(reg.teamId));
    const teamIds = dto.seedRandomly !== false ? shuffle(registered) : registered;

    await manager.delete(TournamentBracket, { tournamentId });
    await manager.delete(Match, { tournamentId });

    const kickOff = new Date(tournament.startDate).getTime();
    const interval = (dto.matchIntervalMinutes || 90) * 60000;
    let scheduled = 0;
    const schedule = async (homeTeamId: string, awayTeamId: string) => {
      const match = await this.progression.createFixture(manager, {
        tournamentId,
        sportType: tournament.sportType,
        homeTeamId,
        awayTeamId,
        venueId: dto.venueId || tournament.venueId || null,
        scheduledStartTime: new Date(kickOff + scheduled * interval),
      });
      scheduled += 1;
      return match.id;
    };

    switch (tournament.tournamentFormat) {
      case TournamentFormat.ROUND_ROBIN:
        for (const [index, fixtures] of roundRobinRounds(teamIds).entries()) {
          await this.saveFixtureRound(manager, tournamentId, index + 1, `Matchday ${index + 1}`, fixtures, schedule);
        }
        break;
      case TournamentFormat.GROUP_AND_KNOCKOUT: {
        const groups = splitIntoGroups(teamIds);
        for (const [index, group] of groups.entries()) {
          await this.saveFixtureRound(manager, tournamentId, index + 1, groupRoundName(index), roundRobinRounds(group).flat(), schedule);
        }
        // Filled with the top two of each group when the group stage is over.
        await this.createKnockoutNodes(manager, tournamentId, groups.length, groups.length + 1);
        break;
      }
      default: {
        const pairings = knockoutPairings(teamIds);
        const [firstRound] = await this.createKnockoutNodes(manager, tournamentId, pairings.length, 1);
        for (const [index, [team1, team2]] of pairings.entries()) {
          const node = firstRound[index];
          node.team1Id = team1;
          node.team2Id = team2;
          if (team2) {
            node.matchId = await schedule(team1, team2);
            await manager.save(TournamentBracket, node);
          } else {
            await this.progression.settle(manager, tournament, node, team1); // a bye
          }
        }
      }
    }

    tournament.tournamentStatus = TournamentStatus.ONGOING;
    await manager.update(Tournament, tournamentId, { tournamentStatus: TournamentStatus.ONGOING });

    const brackets = await manager.find(TournamentBracket, {
      where: { tournamentId },
      relations: ['team1', 'team2', 'winner', 'match'],
      order: { roundNumber: 'ASC', matchSequenceInRound: 'ASC' },
    });
    return {
      message: 'Bracket successfully generated and fixtures scheduled.',
      tournamentFormat: tournament.tournamentFormat,
      totalTeams: teamIds.length,
      bracketsCount: brackets.length,
      brackets,
    };
  }

  private async saveFixtureRound(
    manager: EntityManager,
    tournamentId: string,
    roundNumber: number,
    roundName: string,
    fixtures: Array<[string, string]>,
    schedule: (home: string, away: string) => Promise<string>,
  ) {
    for (const [index, [team1Id, team2Id]] of fixtures.entries()) {
      await manager.save(TournamentBracket, manager.create(TournamentBracket, {
        tournamentId, roundNumber, roundName, matchSequenceInRound: index + 1, team1Id, team2Id,
        matchId: await schedule(team1Id, team2Id),
      }));
    }
  }

  /** Creates every node from the first round to the final, each linked to the one its winner goes to. */
  private async createKnockoutNodes(manager: EntityManager, tournamentId: string, firstRoundSize: number, firstRoundNumber: number) {
    const totalRounds = Math.log2(firstRoundSize) + 1;
    const names = knockoutRoundNames(totalRounds);
    const rounds: TournamentBracket[][] = [];
    for (let round = totalRounds - 1; round >= 0; round -= 1) {
      const next = rounds[0];
      const nodes = Array.from({ length: firstRoundSize / 2 ** round }, (_, i) => manager.create(TournamentBracket, {
        tournamentId,
        roundNumber: firstRoundNumber + round,
        roundName: names[round],
        matchSequenceInRound: i + 1,
        nextBracketId: next?.[Math.floor(i / 2)].id ?? null,
      }));
      rounds.unshift(await manager.save(TournamentBracket, nodes));
    }
    return rounds;
  }

  // =========================================================================
  // 5. PROGRESSION ENGINE & BRACKET TREE
  // =========================================================================

  async getBracketTree(tournamentId: string) {
    const brackets = await this.bracketRepo.find({
      where: { tournamentId },
      relations: ['team1', 'team2', 'winner', 'match', 'match.score', 'match.venue'],
      order: { roundNumber: 'ASC', matchSequenceInRound: 'ASC' },
    });

    const roundsMap = new Map<number, { roundNumber: number; roundName: string; matches: any[] }>();

    for (const b of brackets) {
      if (!roundsMap.has(b.roundNumber)) {
        roundsMap.set(b.roundNumber, {
          roundNumber: b.roundNumber,
          roundName: b.roundName || `Round ${b.roundNumber}`,
          matches: [],
        });
      }
      roundsMap.get(b.roundNumber)?.matches.push({
        bracketId: b.id,
        sequence: b.matchSequenceInRound,
        nextBracketId: b.nextBracketId,
        team1: b.team1 ? { id: b.team1.id, name: b.team1.teamName, logo: b.team1.logoUrl } : null,
        team2: b.team2 ? { id: b.team2.id, name: b.team2.teamName, logo: b.team2.logoUrl } : null,
        winner: b.winner ? { id: b.winner.id, name: b.winner.teamName } : null,
        match: b.match,
      });
    }

    return {
      tournamentId,
      rounds: Array.from(roundsMap.values()),
    };
  }

  async advanceMatchWinner(
    tournamentId: string,
    bracketId: string,
    winnerTeamId: string,
    userId: string,
    isAdmin = false,
  ) {
    const result = await this.progression.withTournament(tournamentId, async (manager, tournament) => {
      if (!isAdmin && !sameId(tournament.organizerId, userId)) {
        throw new ForbiddenException('Only organizer or admin can advance winners');
      }
      const node = await manager.findOne(TournamentBracket, { where: { id: bracketId, tournamentId } });
      if (!node) throw new NotFoundException(`Bracket node ${bracketId} not found`);
      if (!node.team1Id || !node.team2Id) {
        throw new BadRequestException('This fixture is still waiting for its teams');
      }
      if (![node.team1Id, node.team2Id].some((teamId) => sameId(teamId, winnerTeamId))) {
        throw new BadRequestException('Winner must be one of the participating teams in this bracket match');
      }
      this.progression.assertAcceptsResults(tournament, Boolean(node.winnerId));

      if (node.matchId) {
        await manager.update(Match, node.matchId, { matchStatus: MatchStatus.COMPLETED, winnerTeamId });
      }
      const outcome = await this.progression.settle(manager, tournament, node, winnerTeamId);
      return { tournament, outcome, matchId: node.matchId };
    });

    await this.progression.announceChampion(result.tournament, result.outcome);
    return {
      success: true,
      message: 'Winner advanced successfully',
      winnerTeamId,
      matchId: result.matchId,
      isTournamentCompleted: result.outcome.tournamentCompleted,
    };
  }

  async getSchedules(tournamentId: string) {
    return this.matchRepo.find({
      where: { tournamentId },
      relations: ['homeTeam', 'awayTeam', 'venue', 'score', 'winnerTeam'],
      order: { scheduledStartTime: 'ASC' },
    });
  }

  // =========================================================================
  // 6. TOURNAMENT REPORTS & DISPUTES
  // =========================================================================

  async createReport(tournamentId: string, reporterId: string, dto: CreateTournamentReportDto) {
    const tournament = await this.tournamentRepo.findOne({ where: { id: tournamentId } });
    if (!tournament) throw new NotFoundException(`Tournament ${tournamentId} not found`);

    const reportNumber = `TR-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const report = this.reportRepo.create({
      reportNumber,
      tournamentId,
      reporterId,
      reason: dto.reason,
      details: dto.details,
      severity: dto.severity || 'MEDIUM',
      status: TournamentReportStatus.OPEN,
    });

    return this.reportRepo.save(report);
  }

  async listReports(status?: TournamentReportStatus) {
    const qb = this.reportRepo
      .createQueryBuilder('report')
      .leftJoinAndSelect('report.tournament', 'tournament')
      .leftJoinAndSelect('report.reporter', 'reporter');

    if (status) {
      qb.andWhere('report.status = :status', { status });
    }

    qb.orderBy('report.createdAt', 'DESC');
    const reports = await qb.getMany();
    return reports.map((report) => ({ ...report, reporter: report.reporter?.toPrivateJSON() }));
  }

  async resolveReport(reportId: string, adminId: string, dto: ResolveTournamentReportDto) {
    const report = await this.reportRepo.findOne({ where: { id: reportId } });
    if (!report) throw new NotFoundException(`Tournament report ${reportId} not found`);

    report.status = dto.status;
    report.handledByAdminId = adminId;
    report.resolutionNotes = dto.resolutionNotes;

    return this.reportRepo.save(report);
  }

  // =========================================================================
  // 7. DEMO SEEDER
  // =========================================================================

  async seedDemoData() {
    const organizers = await this.userRepo.find({ where: { isTournamentOrganizer: true } });
    const organizer = organizers[0] || (await this.userRepo.findOne({ where: {} }));
    if (!organizer) {
      throw new BadRequestException('No users found to seed tournament demo data.');
    }

    const venues = await this.venueRepo.find();
    const colomboVenue = venues.find((v) => v.city.toLowerCase().includes('colombo')) || venues[0];
    const kandyVenue = venues.find((v) => v.city.toLowerCase().includes('kandy')) || venues[1] || venues[0];

    const teams = await this.teamRepo.find({ take: 8 });

    // 1. Create Colombo Futsal Cup
    let futsalCup = await this.tournamentRepo.findOne({
      where: { tournamentName: 'Colombo Premier Futsal Cup' },
    });

    if (!futsalCup) {
      futsalCup = await this.tournamentRepo.save(
        this.tournamentRepo.create({
          tournamentName: 'Colombo Premier Futsal Cup',
          sportType: 'FOOTBALL' as any,
          tournamentFormat: TournamentFormat.KNOCKOUT_SINGLE,
          organizerId: organizer.id,
          venueId: colomboVenue?.id || null,
          city: 'Colombo',
          minParticipatingTeams: 4,
          maxParticipatingTeams: 8,
          registrationFee: 5000,
          prizePool: 'LKR 100,000 + Trophy',
          startDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
          endDate: new Date(Date.now() + 9 * 86400000).toISOString().split('T')[0],
          registrationDeadline: new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0],
          tournamentStatus: TournamentStatus.OPEN_FOR_REGISTRATION,
          description: 'The premier open futsal tournament in Colombo for club and academy teams.',
          rules: '5-a-side FIFA futsal rules. 20-minute halves. Rolling substitutions.',
        }),
      );

      // Register teams
      if (teams.length >= 4) {
        for (let i = 0; i < Math.min(teams.length, 4); i++) {
          await this.registrationRepo.save(
            this.registrationRepo.create({
              tournamentId: futsalCup.id,
              teamId: teams[i].id,
              registrationStatus: RegistrationStatus.CONFIRMED,
            }),
          );
        }
      }
    }

    // 2. Create Kandy T20 Cricket Championship
    let cricketCup = await this.tournamentRepo.findOne({
      where: { tournamentName: 'Kandy T20 Cricket Championship' },
    });

    if (!cricketCup) {
      cricketCup = await this.tournamentRepo.save(
        this.tournamentRepo.create({
          tournamentName: 'Kandy T20 Cricket Championship',
          sportType: 'CRICKET' as any,
          tournamentFormat: TournamentFormat.ROUND_ROBIN,
          organizerId: organizer.id,
          venueId: kandyVenue?.id || null,
          city: 'Kandy',
          minParticipatingTeams: 4,
          maxParticipatingTeams: 6,
          registrationFee: 7500,
          prizePool: 'LKR 250,000 + Medals',
          startDate: new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
          endDate: new Date(Date.now() + 18 * 86400000).toISOString().split('T')[0],
          registrationDeadline: new Date(Date.now() + 10 * 86400000).toISOString().split('T')[0],
          tournamentStatus: TournamentStatus.OPEN_FOR_REGISTRATION,
          description: 'Central Province annual T20 championship organized for amateur & semi-pro clubs.',
          rules: 'ICC standard T20 rules. White balls, colored clothing.',
        }),
      );
    }

    return {
      success: true,
      message: 'Demo tournament data successfully seeded',
      tournaments: [futsalCup, cricketCup],
    };
  }
}


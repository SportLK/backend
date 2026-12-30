import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { Match, MatchStatus } from '../database/entities/match.entity';
import { MatchScore } from '../database/entities/match-score.entity';
import { Team } from '../database/entities/team.entity';
import { Tournament, TournamentStatus } from '../database/entities/tournament.entity';
import { RegistrationStatus, TournamentRegistration } from '../database/entities/tournament-registration.entity';
import { Venue } from '../database/entities/venue.entity';
import { ProgressionOutcome, TournamentProgressionService } from '../tournaments/bracket/tournament-progression.service';
import { TournamentBracket } from '../database/entities/tournament-bracket.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateMatchDto } from './dto/create-match.dto';
import { UpdateMatchStatusDto } from './dto/update-match-status.dto';
import { UpdateScoreDto } from './dto/update-score.dto';
import { MatchQueryDto } from './dto/match-query.dto';

/** COMPLETED is final: a finished result can be corrected but the match cannot be replayed under the same record. */
const STATUS_CHANGES: Record<MatchStatus, MatchStatus[]> = {
  [MatchStatus.SCHEDULED]: [MatchStatus.LIVE, MatchStatus.COMPLETED, MatchStatus.POSTPONED, MatchStatus.ABANDONED],
  [MatchStatus.POSTPONED]: [MatchStatus.SCHEDULED, MatchStatus.LIVE, MatchStatus.COMPLETED, MatchStatus.ABANDONED],
  [MatchStatus.LIVE]: [MatchStatus.COMPLETED, MatchStatus.POSTPONED, MatchStatus.ABANDONED],
  [MatchStatus.ABANDONED]: [MatchStatus.SCHEDULED, MatchStatus.COMPLETED],
  [MatchStatus.COMPLETED]: [],
};

const sameId = (a: unknown, b: unknown) => String(a) === String(b);

@Injectable()
export class MatchesService {
  private readonly logger = new Logger(MatchesService.name);

  constructor(
    @InjectRepository(Match)
    private readonly matchRepository: Repository<Match>,
    @InjectRepository(MatchScore)
    private readonly scoreRepository: Repository<MatchScore>,
    @InjectRepository(Tournament)
    private readonly tournamentRepository: Repository<Tournament>,
    private readonly notifications: NotificationsService,
    private readonly progression: TournamentProgressionService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Schedule a new match and initialize its scorecard
   */
  async create(createMatchDto: CreateMatchDto, userId?: string): Promise<Match> {
    const { tournamentId, homeTeamId, awayTeamId, venueId, scheduledStartTime, sportType } = createMatchDto;

    if (homeTeamId === awayTeamId) {
      throw new BadRequestException('Home team and Away team cannot be the same team');
    }

    let tournament: Tournament | null = null;
    if (tournamentId) {
      tournament = await this.tournamentRepository.findOne({ where: { id: tournamentId } });
      if (!tournament) {
        throw new NotFoundException(`Tournament with ID ${tournamentId} not found`);
      }
      if (userId && !sameId(tournament.organizerId, userId)) {
        throw new ForbiddenException('Only the tournament organizer can schedule matches for this tournament');
      }
      if ([TournamentStatus.COMPLETED, TournamentStatus.CANCELLED].includes(tournament.tournamentStatus)) {
        throw new BadRequestException('Matches cannot be added to a tournament that has finished or been cancelled');
      }
    }

    const teams = await this.dataSource.manager.find(Team, { where: { id: In([homeTeamId, awayTeamId]) } });
    if (teams.length !== 2) throw new NotFoundException('One of the selected teams does not exist');
    if (venueId && !(await this.dataSource.manager.exists(Venue, { where: { id: venueId } }))) {
      throw new NotFoundException(`Venue with ID ${venueId} not found`);
    }
    if (tournament) {
      const confirmed = await this.dataSource.manager.count(TournamentRegistration, {
        where: {
          tournamentId: tournament.id,
          teamId: In([homeTeamId, awayTeamId]),
          registrationStatus: RegistrationStatus.CONFIRMED,
        },
      });
      if (confirmed !== 2) {
        throw new BadRequestException('Both teams must be confirmed for this tournament before a match can be scheduled');
      }
    }

    const saved = await this.dataSource.transaction((manager) =>
      this.progression.createFixture(
        manager,
        {
          tournamentId: tournament?.id ?? null,
          homeTeamId,
          awayTeamId,
          venueId: venueId || tournament?.venueId || null,
          sportType: sportType ?? tournament?.sportType ?? null,
          scheduledStartTime: new Date(scheduledStartTime),
        },
        userId,
      ),
    );
    return this.findOne(saved.id);
  }

  /**
   * Matches in a tournament belong to its organizer. A friendly has no owner column, so it belongs to
   * whoever is recorded on its scorecard, which is the organizer who created it.
   */
  private async assertCanManage(match: Match, userId: string | undefined, message: string): Promise<void> {
    if (!userId) return;
    if (match.tournament) {
      if (!sameId(match.tournament.organizerId, userId)) throw new ForbiddenException(message);
      return;
    }
    const score = match.score ?? (await this.scoreRepository.findOne({ where: { matchId: match.id } }));
    if (score?.lastUpdatedByUserId && !sameId(score.lastUpdatedByUserId, userId)) throw new ForbiddenException(message);
  }

  /**
   * Get all live matches (status = LIVE) with latest scores
   */
  async findLiveMatches(): Promise<Match[]> {
    try {
      return await this.matchRepository.find({
        where: { matchStatus: MatchStatus.LIVE },
        relations: ['homeTeam', 'awayTeam', 'venue', 'tournament', 'score'],
        order: { scheduledStartTime: 'ASC' },
      });
    } catch (error) {
      this.logger.error('Failed to load live matches from the database', error instanceof Error ? error.stack : undefined);
      throw error;
    }
  }

  /**
   * Get all matches with optional filters (tournament, team, venue, status, date)
   */
  async findAll(query: MatchQueryDto): Promise<Match[]> {
    const { tournamentId, teamId, venueId, matchStatus, date, sportType } = query;

    const qb = this.matchRepository
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.homeTeam', 'homeTeam')
      .leftJoinAndSelect('m.awayTeam', 'awayTeam')
      .leftJoinAndSelect('m.venue', 'venue')
      .leftJoinAndSelect('m.tournament', 'tournament')
      .leftJoinAndSelect('m.score', 'score')
      .leftJoinAndSelect('m.winnerTeam', 'winnerTeam');

    if (tournamentId) {
      qb.andWhere('m.tournament_id = :tournamentId', { tournamentId });
    }

    if (teamId) {
      qb.andWhere('(m.home_team_id = :teamId OR m.away_team_id = :teamId)', { teamId });
    }

    if (venueId) {
      qb.andWhere('m.venue_id = :venueId', { venueId });
    }

    if (matchStatus) {
      qb.andWhere('m.match_status = :matchStatus', { matchStatus });
    }

    if (sportType) qb.andWhere('m.sport_type = :sportType', { sportType });

    if (date) {
      qb.andWhere('DATE(m.scheduled_start_time) = :date', { date });
    }

    qb.orderBy('m.scheduled_start_time', 'ASC');

    try {
      return await qb.getMany();
    } catch (error) {
      this.logger.error('Failed to load matches from the database', error instanceof Error ? error.stack : undefined);
      throw error;
    }
  }

  /**
   * Get single match by ID with full details
   */
  async findOne(id: string): Promise<Match> {
    const match = await this.matchRepository.findOne({
      where: { id },
      relations: ['homeTeam', 'awayTeam', 'venue', 'tournament', 'score', 'winnerTeam'],
    });

    if (!match) {
      throw new NotFoundException(`Match with ID ${id} not found`);
    }

    return match;
  }

  /**
   * Update match status (e.g. SCHEDULED -> LIVE -> COMPLETED)
   */
  async updateStatus(id: string, updateDto: UpdateMatchStatusDto, userId?: string): Promise<Match> {
    const current = await this.findOne(id);
    await this.assertCanManage(current, userId, 'Only the tournament organizer can change match status');

    const { matchStatus, winnerTeamId } = updateDto;
    if (winnerTeamId && ![current.homeTeamId, current.awayTeamId].some((teamId) => sameId(teamId, winnerTeamId))) {
      throw new BadRequestException('Winner team must be either the home team or away team');
    }

    if (current.tournamentId) {
      const { tournament, outcome } = await this.progression.withTournament(current.tournamentId, async (manager, event) => {
        // Read again now that this tournament is locked, in case another device got there first.
        const match = await manager.findOneOrFail(Match, { where: { id } });
        this.progression.assertAcceptsResults(event, match.matchStatus === MatchStatus.COMPLETED);
        const node = await manager.findOne(TournamentBracket, { where: { matchId: id } });
        const winner = await this.applyStatus(manager, match, updateDto, userId, this.progression.requiresWinner(event, node));
        let result: ProgressionOutcome = { tournamentCompleted: false, championTeamId: null };
        if (node && (matchStatus === MatchStatus.COMPLETED || matchStatus === MatchStatus.ABANDONED)) {
          result = await this.progression.settle(manager, event, node, winner);
        }
        return { tournament: event, outcome: result };
      });
      await this.progression.announceChampion(tournament, outcome);
    } else {
      await this.dataSource.transaction(async (manager) => {
        const match = await manager.findOneOrFail(Match, { where: { id } });
        await this.applyStatus(manager, match, updateDto, userId, false);
      });
    }
    return this.findOne(id);
  }

  /** Validates and stores the status, winner and score together. Returns the winner now on record. */
  private async applyStatus(
    manager: EntityManager,
    match: Match,
    dto: UpdateMatchStatusDto,
    userId: string | undefined,
    needsWinner: boolean,
  ): Promise<string | null> {
    if (dto.matchStatus !== match.matchStatus && !STATUS_CHANGES[match.matchStatus].includes(dto.matchStatus)) {
      throw new BadRequestException(
        `A match that is ${match.matchStatus.toLowerCase()} cannot be changed to ${dto.matchStatus.toLowerCase()}`,
      );
    }
    const winner = dto.matchStatus === MatchStatus.COMPLETED ? dto.winnerTeamId ?? match.winnerTeamId ?? null : null;
    if (dto.matchStatus === MatchStatus.COMPLETED && needsWinner && !winner) {
      throw new BadRequestException('Choose the winning team: a knockout match cannot end without one');
    }
    match.matchStatus = dto.matchStatus;
    match.winnerTeamId = winner;
    await manager.update(Match, match.id, { matchStatus: match.matchStatus, winnerTeamId: winner });
    if (dto.homeTeamScoreDisplay || dto.awayTeamScoreDisplay || dto.detailedScorecardJson) {
      await this.saveScore(manager, match.id, dto, userId);
    }
    return winner;
  }

  /**
   * Update live match score and scorecard JSON
   */
  async updateScore(matchId: string, scoreDto: UpdateScoreDto, userId?: string): Promise<MatchScore> {
    const match = await this.findOne(matchId);
    await this.assertCanManage(match, userId, 'Only the tournament organizer can update live scores');
    if (match.tournament?.tournamentStatus === TournamentStatus.CANCELLED) {
      throw new BadRequestException('This tournament has been cancelled, so its matches cannot be changed');
    }
    return this.dataSource.transaction((manager) => this.saveScore(manager, matchId, scoreDto, userId));
  }

  private async saveScore(
    manager: EntityManager,
    matchId: string,
    dto: Pick<UpdateScoreDto, 'homeTeamScoreDisplay' | 'awayTeamScoreDisplay' | 'detailedScorecardJson'>,
    userId?: string,
  ): Promise<MatchScore> {
    const score = (await manager.findOne(MatchScore, { where: { matchId } })) ?? manager.create(MatchScore, { matchId });
    if (dto.homeTeamScoreDisplay !== undefined) score.homeTeamScoreDisplay = dto.homeTeamScoreDisplay;
    if (dto.awayTeamScoreDisplay !== undefined) score.awayTeamScoreDisplay = dto.awayTeamScoreDisplay;
    if (dto.detailedScorecardJson !== undefined) score.detailedScorecardJson = dto.detailedScorecardJson;
    if (userId !== undefined) score.lastUpdatedByUserId = userId;
    return manager.save(MatchScore, score);
  }

  async verifyMatchResult(
    matchId: string,
    userId: string,
    action: 'CONFIRMED' | 'DISPUTED',
    notes?: string,
  ): Promise<Match> {
    const match = await this.findOne(matchId);

    const managesHome =
      match.homeTeam && String(match.homeTeam.managerId) === String(userId);
    const managesAway =
      match.awayTeam && String(match.awayTeam.managerId) === String(userId);

    if (!managesHome && !managesAway) {
      throw new ForbiddenException(
        'Only a manager of a participating team can verify or dispute this match result',
      );
    }

    if (match.matchStatus !== MatchStatus.COMPLETED) {
      throw new BadRequestException('Only a finished match has a result to confirm or dispute');
    }

    let score = await this.scoreRepository.findOne({ where: { matchId } });
    if (!score) {
      score = this.scoreRepository.create({
        matchId,
        homeTeamScoreDisplay: '0',
        awayTeamScoreDisplay: '0',
      });
    }

    score.detailedScorecardJson = {
      ...(score.detailedScorecardJson || {}),
      teamVerificationStatus: action,
      verificationNotes: notes?.trim() || undefined,
      verifiedByUserId: userId,
      verifiedByTeamId: managesHome ? match.homeTeamId : match.awayTeamId,
      verifiedAt: new Date().toISOString(),
    };
    await this.scoreRepository.save(score);

    if (match.tournament?.organizerId) {
      const teamLabel = managesHome
        ? match.homeTeam.teamName
        : match.awayTeam.teamName;
      await this.notifications
        .create(
          match.tournament.organizerId,
          action === 'CONFIRMED'
            ? 'Match Result Confirmed by Team Manager'
            : 'Match Result Disputed by Team Manager',
          `${teamLabel} ${action === 'CONFIRMED' ? 'confirmed' : 'disputed'} the result for ${match.homeTeam?.teamName || 'Home'} vs ${match.awayTeam?.teamName || 'Away'}${notes?.trim() ? ` — Note: ${notes.trim()}` : ''}.`,
          'SCORE_UPDATE',
        )
        .catch(() => undefined);
    }

    return this.findOne(matchId);
  }

  /**
   * Cancel or delete a match
   */
  async remove(id: string, userId?: string, isAdmin = false): Promise<{ message: string }> {
    const match = await this.findOne(id);
    if (!isAdmin) {
      await this.assertCanManage(match, userId, 'Only the tournament organizer or an admin can delete this match');
    }
    await this.matchRepository.remove(match);
    return { message: `Match ${id} deleted successfully` };
  }
}

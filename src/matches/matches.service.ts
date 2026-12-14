import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Match, MatchStatus } from '../database/entities/match.entity';
import { MatchScore } from '../database/entities/match-score.entity';
import { Tournament } from '../database/entities/tournament.entity';
import { TournamentBracket } from '../database/entities/tournament-bracket.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateMatchDto } from './dto/create-match.dto';
import { UpdateMatchStatusDto } from './dto/update-match-status.dto';
import { UpdateScoreDto } from './dto/update-score.dto';
import { MatchQueryDto } from './dto/match-query.dto';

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
    @InjectRepository(TournamentBracket)
    private readonly bracketRepository: Repository<TournamentBracket>,
    private readonly notifications: NotificationsService,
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
      if (userId && String(tournament.organizerId) !== String(userId)) {
        throw new ForbiddenException('Only the tournament organizer can schedule matches for this tournament');
      }
    }

    const match = this.matchRepository.create({
      tournamentId: tournamentId || null,
      homeTeamId,
      awayTeamId,
      venueId: venueId || tournament?.venueId || null,
      sportType: sportType ?? tournament?.sportType ?? null,
      scheduledStartTime: new Date(scheduledStartTime),
      matchStatus: MatchStatus.SCHEDULED,
    });

    const savedMatch = await this.matchRepository.save(match);

    // Initialize blank scorecard
    const initialScore = this.scoreRepository.create({
      matchId: savedMatch.id,
      homeTeamScoreDisplay: '0',
      awayTeamScoreDisplay: '0',
      detailedScorecardJson: {
        events: [],
        timeline: [],
        status: 'Not started',
      },
    });
    await this.scoreRepository.save(initialScore);

    return this.findOne(savedMatch.id);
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
    const match = await this.findOne(id);

    if (userId && match.tournament && String(match.tournament.organizerId) !== String(userId)) {
      throw new ForbiddenException('Only the tournament organizer can change match status');
    }

    match.matchStatus = updateDto.matchStatus;

    if (updateDto.winnerTeamId) {
      if (
        updateDto.winnerTeamId !== match.homeTeamId &&
        updateDto.winnerTeamId !== match.awayTeamId
      ) {
        throw new BadRequestException('Winner team must be either the home team or away team');
      }
      match.winnerTeamId = updateDto.winnerTeamId;
    }

    await this.matchRepository.save(match);

    // Sync bracket node & advance winner to next round when match is completed with a winner
    if (updateDto.matchStatus === MatchStatus.COMPLETED && updateDto.winnerTeamId) {
      await this.syncBracketWinner(match, updateDto.winnerTeamId);
    }

    // Update score display if included
    if (
      updateDto.homeTeamScoreDisplay ||
      updateDto.awayTeamScoreDisplay ||
      updateDto.detailedScorecardJson
    ) {
      await this.updateScore(
        id,
        {
          homeTeamScoreDisplay: updateDto.homeTeamScoreDisplay,
          awayTeamScoreDisplay: updateDto.awayTeamScoreDisplay,
          detailedScorecardJson: updateDto.detailedScorecardJson,
          lastUpdatedByUserId: userId ?? updateDto.lastUpdatedByUserId,
        },
        userId,
      );
    }

    return this.findOne(id);
  }

  /**
   * Keep knockout bracket tree synced when a match result is finalized or updated.
   */
  private async syncBracketWinner(match: Match, winnerTeamId: string): Promise<void> {
    const bracket = await this.bracketRepository.findOne({ where: { matchId: match.id } });
    if (!bracket) return;

    bracket.winnerId = winnerTeamId;
    await this.bracketRepository.save(bracket);

    if (!bracket.nextBracketId) return;

    const nextBracket = await this.bracketRepository.findOne({
      where: { id: bracket.nextBracketId },
    });
    if (!nextBracket) return;

    if (bracket.matchSequenceInRound % 2 === 1) {
      nextBracket.team1Id = winnerTeamId;
    } else {
      nextBracket.team2Id = winnerTeamId;
    }

    if (nextBracket.team1Id && nextBracket.team2Id && !nextBracket.matchId) {
      const nextMatch = this.matchRepository.create({
        tournamentId: match.tournamentId,
        sportType: match.sportType,
        homeTeamId: nextBracket.team1Id,
        awayTeamId: nextBracket.team2Id,
        venueId: match.venueId,
        scheduledStartTime: new Date(Date.now() + 24 * 3600000),
        matchStatus: MatchStatus.SCHEDULED,
      });
      const savedNext = await this.matchRepository.save(nextMatch);
      const initialScore = this.scoreRepository.create({
        matchId: savedNext.id,
        homeTeamScoreDisplay: '0',
        awayTeamScoreDisplay: '0',
        detailedScorecardJson: { events: [], timeline: [], currentStatus: 'Scheduled next round' },
      });
      await this.scoreRepository.save(initialScore);
      nextBracket.matchId = savedNext.id;
    } else if (nextBracket.matchId) {
      // If result was edited and next match hasn't completed yet, update its team slot cleanly
      const nextMatch = await this.matchRepository.findOne({ where: { id: nextBracket.matchId } });
      if (nextMatch && nextMatch.matchStatus === MatchStatus.SCHEDULED) {
        if (bracket.matchSequenceInRound % 2 === 1) {
          nextMatch.homeTeamId = winnerTeamId;
        } else {
          nextMatch.awayTeamId = winnerTeamId;
        }
        await this.matchRepository.save(nextMatch);
      }
    }

    await this.bracketRepository.save(nextBracket);
  }

  /**
   * Update live match score and scorecard JSON
   */
  async updateScore(matchId: string, scoreDto: UpdateScoreDto, userId?: string): Promise<MatchScore> {
    const match = await this.findOne(matchId);

    if (userId && match.tournament && String(match.tournament.organizerId) !== String(userId)) {
      throw new ForbiddenException('Only the tournament organizer can update live scores');
    }

    let score = await this.scoreRepository.findOne({ where: { matchId } });

    if (!score) {
      score = this.scoreRepository.create({ matchId });
    }

    if (scoreDto.homeTeamScoreDisplay !== undefined) {
      score.homeTeamScoreDisplay = scoreDto.homeTeamScoreDisplay;
    }

    if (scoreDto.awayTeamScoreDisplay !== undefined) {
      score.awayTeamScoreDisplay = scoreDto.awayTeamScoreDisplay;
    }

    if (scoreDto.detailedScorecardJson !== undefined) {
      score.detailedScorecardJson = scoreDto.detailedScorecardJson;
    }

    const updatedBy = userId ?? scoreDto.lastUpdatedByUserId;
    if (updatedBy !== undefined) {
      score.lastUpdatedByUserId = updatedBy;
    }

    return this.scoreRepository.save(score);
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
    if (!isAdmin && userId && match.tournament && String(match.tournament.organizerId) !== String(userId)) {
      throw new ForbiddenException('Only the tournament organizer or an admin can delete this match');
    }
    await this.matchRepository.remove(match);
    return { message: `Match ${id} deleted successfully` };
  }
}

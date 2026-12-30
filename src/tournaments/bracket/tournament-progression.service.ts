import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { Match, MatchStatus } from '../../database/entities/match.entity';
import { MatchScore } from '../../database/entities/match-score.entity';
import { Team } from '../../database/entities/team.entity';
import { TournamentBracket } from '../../database/entities/tournament-bracket.entity';
import { Tournament, TournamentFormat, TournamentStatus } from '../../database/entities/tournament.entity';
import { NotificationsService } from '../../notifications/notifications.service';
import { groupQualifierPairings, isGroupRound, leadingNumber, rankTeams } from './bracket-engine';

export interface ProgressionOutcome {
  tournamentCompleted: boolean;
  /** Set when this result decided, or changed, the champion. */
  championTeamId: string | null;
}

const NOTHING: ProgressionOutcome = { tournamentCompleted: false, championTeamId: null };
const DAY_MS = 24 * 3600000;
const NOT_STARTED = [MatchStatus.SCHEDULED, MatchStatus.POSTPONED];
const same = (a: unknown, b: unknown) => a != null && b != null && String(a) === String(b);

/**
 * The single place that decides what a result does to a tournament, used both by the live scorer
 * and by crowning a winner in the bracket.
 */
@Injectable()
export class TournamentProgressionService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Runs work that changes one tournament's bracket, one caller at a time. READ COMMITTED matters:
   * after waiting for the lock, TiDB would otherwise keep reading the snapshot from before the wait
   * and two semi-finals finishing together could each miss the other's result.
   */
  withTournament<T>(tournamentId: string, work: (manager: EntityManager, tournament: Tournament) => Promise<T>): Promise<T> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const tournament = await manager.findOne(Tournament, {
        where: { id: tournamentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!tournament) throw new NotFoundException(`Tournament with ID ${tournamentId} not found`);
      return work(manager, tournament);
    });
  }

  async createFixture(
    manager: EntityManager,
    fixture: Pick<Match, 'homeTeamId' | 'awayTeamId' | 'scheduledStartTime' | 'tournamentId' | 'sportType' | 'venueId'>,
    createdByUserId?: string,
  ): Promise<Match> {
    const match = await manager.save(Match, manager.create(Match, { ...fixture, matchStatus: MatchStatus.SCHEDULED }));
    await manager.save(MatchScore, manager.create(MatchScore, {
      matchId: match.id,
      homeTeamScoreDisplay: '0',
      awayTeamScoreDisplay: '0',
      detailedScorecardJson: { events: [], timeline: [], currentStatus: 'Scheduled fixture' },
      lastUpdatedByUserId: createdByUserId,
    }));
    return match;
  }

  /** Knockout fixtures need a winner; league and group fixtures may end level. */
  requiresWinner(tournament: Tournament, node: TournamentBracket | null): boolean {
    return Boolean(node) && tournament.tournamentFormat !== TournamentFormat.ROUND_ROBIN && !isGroupRound(node!.roundName);
  }

  /** Corrections to a recorded result stay possible after the event; new results do not. */
  assertAcceptsResults(tournament: Tournament, isCorrection: boolean): void {
    if (tournament.tournamentStatus === TournamentStatus.CANCELLED) {
      throw new BadRequestException('This tournament has been cancelled, so its matches cannot be changed');
    }
    if (tournament.tournamentStatus === TournamentStatus.COMPLETED && !isCorrection) {
      throw new BadRequestException('This tournament has already finished');
    }
  }

  /** Records a finished fixture on its bracket node and moves the tournament forward. */
  async settle(
    manager: EntityManager,
    tournament: Tournament,
    node: TournamentBracket,
    winnerTeamId: string | null,
  ): Promise<ProgressionOutcome> {
    const changed = !same(node.winnerId, winnerTeamId) && !(node.winnerId === null && winnerTeamId === null);
    node.winnerId = winnerTeamId;
    await manager.save(TournamentBracket, node);

    if (tournament.tournamentFormat === TournamentFormat.ROUND_ROBIN) {
      const nodes = await this.nodes(manager, tournament.id);
      const ranked = await this.standings(manager, nodes);
      return ranked ? this.complete(manager, tournament, ranked[0]) : NOTHING;
    }
    if (isGroupRound(node.roundName)) {
      await this.seedKnockoutFromGroups(manager, tournament);
      return NOTHING;
    }
    if (!winnerTeamId) return NOTHING;
    if (node.nextBracketId) {
      const next = await manager.findOneOrFail(TournamentBracket, { where: { id: node.nextBracketId } });
      await this.placeTeam(manager, tournament, next, node.matchSequenceInRound % 2 === 1 ? 'team1Id' : 'team2Id', winnerTeamId, node);
      return NOTHING;
    }
    const outcome = await this.complete(manager, tournament, winnerTeamId);
    return changed ? { ...outcome, championTeamId: winnerTeamId } : outcome;
  }

  /** Sent after the transaction, so a notification problem can never undo a recorded result. */
  async announceChampion(tournament: Tournament, outcome: ProgressionOutcome): Promise<void> {
    if (!outcome.championTeamId) return;
    const champion = await this.dataSource.manager.findOne(Team, { where: { id: outcome.championTeamId } });
    if (!champion?.managerId) return;
    await this.notifications.create(
      champion.managerId,
      'Tournament Champions!',
      `Congratulations! Your team "${champion.teamName}" has won the "${tournament.tournamentName}"!`,
      'SYSTEM',
    ).catch(() => undefined);
  }

  /** Puts a team into a knockout slot, creating or correcting that node's fixture. */
  async placeTeam(
    manager: EntityManager,
    tournament: Tournament,
    node: TournamentBracket,
    slot: 'team1Id' | 'team2Id',
    teamId: string,
    feeder?: TournamentBracket,
  ): Promise<void> {
    if (same(node[slot], teamId)) return;
    const match = node.matchId ? await manager.findOne(Match, { where: { id: node.matchId } }) : null;
    if (node.winnerId || (match && !NOT_STARTED.includes(match.matchStatus))) {
      throw new ConflictException('This result can no longer be changed because the next round has already started');
    }
    node[slot] = teamId;
    if (match) {
      match[slot === 'team1Id' ? 'homeTeamId' : 'awayTeamId'] = teamId;
      await manager.save(Match, match);
    } else if (node.team1Id && node.team2Id) {
      const feederMatch = feeder?.matchId ? await manager.findOne(Match, { where: { id: feeder.matchId } }) : null;
      const after = Math.max(
        Date.now(),
        new Date(tournament.startDate).getTime(),
        feederMatch ? new Date(feederMatch.scheduledStartTime).getTime() : 0,
      );
      const created = await this.createFixture(manager, {
        tournamentId: tournament.id,
        sportType: tournament.sportType,
        homeTeamId: node.team1Id,
        awayTeamId: node.team2Id,
        venueId: feederMatch?.venueId ?? tournament.venueId,
        scheduledStartTime: new Date(after + DAY_MS),
      });
      node.matchId = created.id;
    }
    await manager.save(TournamentBracket, node);
  }

  private nodes(manager: EntityManager, tournamentId: string) {
    return manager.find(TournamentBracket, {
      where: { tournamentId },
      order: { roundNumber: 'ASC', matchSequenceInRound: 'ASC' },
    });
  }

  /** Final order of the teams in these fixtures, or null while any fixture is still to be decided. */
  private async standings(manager: EntityManager, nodes: TournamentBracket[]): Promise<string[] | null> {
    const matchIds = nodes.map((node) => node.matchId).filter((id): id is string => Boolean(id));
    const matches = matchIds.length ? await manager.find(Match, { where: { id: In(matchIds) } }) : [];
    const scores = matchIds.length ? await manager.find(MatchScore, { where: { matchId: In(matchIds) } }) : [];
    const matchById = new Map(matches.map((match) => [String(match.id), match]));
    const scoreByMatch = new Map(scores.map((score) => [String(score.matchId), score]));

    const results = nodes.map((node) => {
      const status = node.matchId ? matchById.get(String(node.matchId))?.matchStatus : undefined;
      const decided = Boolean(node.winnerId) || status === MatchStatus.COMPLETED || status === MatchStatus.ABANDONED;
      if (!decided || !node.team1Id || !node.team2Id) return null;
      const score = scoreByMatch.get(String(node.matchId));
      return {
        homeId: String(node.team1Id),
        awayId: String(node.team2Id),
        winnerId: node.winnerId ? String(node.winnerId) : null,
        homeScore: leadingNumber(score?.homeTeamScoreDisplay),
        awayScore: leadingNumber(score?.awayTeamScoreDisplay),
      };
    });
    if (results.some((result) => result === null)) return null;
    const complete = results as NonNullable<(typeof results)[number]>[];
    const teamIds = [...new Set(complete.flatMap((result) => [result.homeId, result.awayId]))];
    return rankTeams(teamIds, complete);
  }

  /** Once every group is decided, fills the first knockout round with the top two of each. */
  private async seedKnockoutFromGroups(manager: EntityManager, tournament: Tournament): Promise<void> {
    const nodes = await this.nodes(manager, tournament.id);
    const groupNumbers = [...new Set(nodes.filter((n) => isGroupRound(n.roundName)).map((n) => n.roundNumber))];
    const ranked: string[][] = [];
    for (const number of groupNumbers) {
      const order = await this.standings(manager, nodes.filter((n) => n.roundNumber === number));
      if (!order) return;
      ranked.push(order);
    }
    const firstRound = nodes.filter((n) => n.roundNumber === Math.max(...groupNumbers) + 1);
    const lastGroupNode = nodes.filter((n) => isGroupRound(n.roundName)).at(-1);
    const pairings = groupQualifierPairings(ranked);
    for (const [index, [home, away]] of pairings.entries()) {
      await this.placeTeam(manager, tournament, firstRound[index], 'team1Id', home, lastGroupNode);
      await this.placeTeam(manager, tournament, firstRound[index], 'team2Id', away, lastGroupNode);
    }
  }

  private async complete(manager: EntityManager, tournament: Tournament, championTeamId: string): Promise<ProgressionOutcome> {
    if (tournament.tournamentStatus === TournamentStatus.COMPLETED) return { tournamentCompleted: true, championTeamId: null };
    tournament.tournamentStatus = TournamentStatus.COMPLETED;
    await manager.update(Tournament, tournament.id, { tournamentStatus: TournamentStatus.COMPLETED });
    return { tournamentCompleted: true, championTeamId };
  }
}

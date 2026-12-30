import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Match, MatchStatus } from '../database/entities/match.entity';
import { Team } from '../database/entities/team.entity';
import { Venue } from '../database/entities/venue.entity';
import { Tournament } from '../database/entities/tournament.entity';
import { User } from '../database/entities/user.entity';

@Injectable()
export class StatisticsService {
  private readonly logger = new Logger(StatisticsService.name);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * Get high-level platform overview metrics (Admin Dashboard - FR-30, UC-17)
   */
  async getOverview(isAdmin = false): Promise<any> {
    // Errors are not caught here: a dashboard that shows zeros during an outage looks like lost data.
    const rows = (sql: string): Promise<any[]> => this.dataSource.query(sql);
    const scalar = async (sql: string): Promise<number> => Number((await rows(sql))[0]?.total ?? 0);

    const calcDeltaPct = (curr: number, prev: number): number => {
      if (curr === 0 && prev === 0) return 0;
      if (prev === 0) return 100;
      return Math.round(((curr - prev) / prev) * 1000) / 10;
    };

    const [
      matchesCountResult,
      matchesByStatusResult,
      venuesCountResult,
      teamsCountResult,
      tournamentsCountResult,
      activeTournamentsCount,
      usersCountResult,
      pendingApplicationsCount,
      openPlatformReports,
      openTeamReports,
      openTournamentReports,
      usersThisMonth,
      usersPrevMonth,
      teamsThisMonth,
      teamsPrevMonth,
      tournamentsThisMonth,
      tournamentsPrevMonth,
      matchesThisMonth,
      matchesPrevMonth,
      dailyUserSignups,
      dailyPostActivity,
      dailyTeamActivity,
      dailyMatchActivity,
      databaseToday,
    ] = await Promise.all([
      rows('SELECT COUNT(*) as total FROM matches'),
      rows('SELECT match_status as status, COUNT(*) as count FROM matches GROUP BY match_status'),
      rows('SELECT COUNT(*) as total, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active FROM venues'),
      rows("SELECT COUNT(*) as total FROM teams WHERE status = 'ACTIVE'"),
      rows('SELECT COUNT(*) as total FROM tournaments'),
      scalar("SELECT COUNT(*) as total FROM tournaments WHERE tournament_status IN ('OPEN_FOR_REGISTRATION', 'ONGOING')"),
      rows('SELECT COUNT(*) as total, SUM(CASE WHEN is_team_manager = 1 THEN 1 ELSE 0 END) as managers, SUM(CASE WHEN is_tournament_organizer = 1 THEN 1 ELSE 0 END) as organizers FROM users'),
      scalar("SELECT COUNT(*) as total FROM role_applications WHERE status = 'PENDING'"),
      scalar("SELECT COUNT(*) as total FROM reports WHERE status IN ('open', 'reviewing')"),
      scalar("SELECT COUNT(*) as total FROM team_reports WHERE status IN ('OPEN', 'IN_REVIEW')"),
      scalar("SELECT COUNT(*) as total FROM tournament_reports WHERE status IN ('OPEN', 'IN_REVIEW')"),
      scalar('SELECT COUNT(*) as total FROM users WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM users WHERE created_at >= DATE_SUB(NOW(), INTERVAL 60 DAY) AND created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM teams WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM teams WHERE created_at >= DATE_SUB(NOW(), INTERVAL 60 DAY) AND created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM tournaments WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM tournaments WHERE created_at >= DATE_SUB(NOW(), INTERVAL 60 DAY) AND created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM matches WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      scalar('SELECT COUNT(*) as total FROM matches WHERE created_at >= DATE_SUB(NOW(), INTERVAL 60 DAY) AND created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)'),
      rows('SELECT DATE_FORMAT(created_at, \'%Y-%m-%d\') as d, COUNT(*) as cnt FROM users WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY d'),
      rows('SELECT DATE_FORMAT(created_at, \'%Y-%m-%d\') as d, COUNT(*) as cnt FROM community_posts WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY d'),
      rows('SELECT DATE_FORMAT(created_at, \'%Y-%m-%d\') as d, COUNT(*) as cnt FROM teams WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY d'),
      rows('SELECT DATE_FORMAT(created_at, \'%Y-%m-%d\') as d, COUNT(*) as cnt FROM matches WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY d'),
      rows('SELECT DATE_FORMAT(CURDATE(), \'%Y-%m-%d\') as d'),
    ]);

    const statusBreakdown = (matchesByStatusResult || []).reduce((acc: any, row: any) => {
      acc[row.status] = Number(row.count);
      return acc;
    }, {
      SCHEDULED: 0,
      LIVE: 0,
      COMPLETED: 0,
      ABANDONED: 0,
      POSTPONED: 0,
    });

    const toDayMap = (activity: any[]) => new Map<string, number>(activity.map((r) => [String(r.d), Number(r.cnt || 0)]));

    const userMap = toDayMap(dailyUserSignups);
    const postMap = toDayMap(dailyPostActivity);
    const teamMap = toDayMap(dailyTeamActivity);
    const matchMap = toDayMap(dailyMatchActivity);

    const dailyActivity: Array<{ date: string; day: string; players: number; teams: number }> = [];
    // Days are counted from the database's date, the same clock that groups the rows above.
    const today = new Date(`${databaseToday[0].d}T00:00:00Z`).getTime();
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(today - offset * 86400000);
      const iso = date.toISOString().slice(0, 10);
      const dayLabel = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
      dailyActivity.push({
        date: iso,
        day: dayLabel,
        players: (userMap.get(iso) || 0) + (postMap.get(iso) || 0),
        teams: (teamMap.get(iso) || 0) + (matchMap.get(iso) || 0),
      });
    }

    const totalOpenReports = openPlatformReports + openTeamReports + openTournamentReports;
    const totalMatches = Number(matchesCountResult[0]?.total || 0);
    const activeTeams = Number(teamsCountResult[0]?.total || 0);
    const totalTournaments = Number(tournamentsCountResult[0]?.total || 0);
    const totalUsers = Number(usersCountResult[0]?.total || 0);

    return {
      matches: {
        total: totalMatches,
        byStatus: statusBreakdown,
      },
      venues: {
        total: Number(venuesCountResult[0]?.total || 0),
        active: Number(venuesCountResult[0]?.active || 0),
      },
      teams: {
        activeTotal: activeTeams,
      },
      tournaments: {
        total: totalTournaments,
        active: activeTournamentsCount,
      },
      users: {
        total: totalUsers,
        managers: Number(usersCountResult[0]?.managers || 0),
        organizers: Number(usersCountResult[0]?.organizers || 0),
      },
      growth: {
        usersPct: calcDeltaPct(usersThisMonth, usersPrevMonth),
        teamsPct: calcDeltaPct(teamsThisMonth, teamsPrevMonth),
        tournamentsPct: calcDeltaPct(tournamentsThisMonth, tournamentsPrevMonth),
        matchesPct: calcDeltaPct(matchesThisMonth, matchesPrevMonth),
      },
      ...(isAdmin && {
        needsAttention: {
          pendingApplications: pendingApplicationsCount,
          openReports: totalOpenReports,
          openTournamentReports: Number(openTournamentReports || 0),
          liveOrAwaitingMatches: Number(statusBreakdown.LIVE || 0) + Number(statusBreakdown.SCHEDULED || 0),
        },
      }),
      dailyActivity,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Get match statistics & breakdown by sports
   */
  async getMatchStatistics(): Promise<any> {
    const [matchesBySport, recentCompletedMatches] = await Promise.all([
      this.dataSource.query(`
        SELECT 
          COALESCE(m.sport_type, t.sport_type, 'FRIENDLY') as sportType,
          COUNT(m.id) as totalMatches,
          SUM(CASE WHEN m.match_status = 'COMPLETED' THEN 1 ELSE 0 END) as completedMatches,
          SUM(CASE WHEN m.match_status = 'LIVE' THEN 1 ELSE 0 END) as liveMatches
        FROM matches m
        LEFT JOIN tournaments t ON m.tournament_id = t.id
        GROUP BY COALESCE(m.sport_type, t.sport_type, 'FRIENDLY')
      `),
      this.dataSource.query(`
        SELECT 
          m.id,
          m.scheduled_start_time as scheduledStartTime,
          ht.team_name as homeTeam,
          at.team_name as awayTeam,
          wt.team_name as winnerTeam,
          s.home_team_score_display as homeScore,
          s.away_team_score_display as awayScore,
          v.venue_name as venueName
        FROM matches m
        LEFT JOIN teams ht ON m.home_team_id = ht.id
        LEFT JOIN teams at ON m.away_team_id = at.id
        LEFT JOIN teams wt ON m.winner_team_id = wt.id
        LEFT JOIN match_scores s ON m.id = s.match_id
        LEFT JOIN venues v ON m.venue_id = v.id
        WHERE m.match_status = 'COMPLETED'
        ORDER BY m.scheduled_start_time DESC
        LIMIT 10
      `),
    ]);

    return {
      sportsBreakdown: matchesBySport.map((row: any) => ({
        sportType: row.sportType,
        totalMatches: Number(row.totalMatches),
        completedMatches: Number(row.completedMatches),
        liveMatches: Number(row.liveMatches),
      })),
      recentCompleted: recentCompletedMatches,
    };
  }

  /**
   * Get venue utilization and distribution statistics
   */
  async getVenueStatistics(): Promise<any> {
    const [topVenues, cityDistribution, facilityStats] = await Promise.all([
      this.dataSource.query(`
        SELECT 
          v.id,
          v.venue_name as venueName,
          v.city,
          v.district,
          COUNT(m.id) as matchesHosted
        FROM venues v
        LEFT JOIN matches m ON v.id = m.venue_id
        WHERE v.is_active = 1
        GROUP BY v.id, v.venue_name, v.city, v.district
        ORDER BY matchesHosted DESC
        LIMIT 10
      `),
      this.dataSource.query(`
        SELECT 
          city,
          COUNT(*) as venueCount
        FROM venues
        WHERE is_active = 1
        GROUP BY city
        ORDER BY venueCount DESC
      `),
      this.dataSource.query(`
        SELECT 
          SUM(has_floodlights) as floodlitVenues,
          SUM(has_parking) as parkingVenues,
          SUM(has_changing_rooms) as changingRoomVenues,
          COUNT(*) as totalFacilities
        FROM venue_facilities
      `),
    ]);

    return {
      topVenues: topVenues.map((v: any) => ({
        ...v,
        matchesHosted: Number(v.matchesHosted),
      })),
      cityDistribution: cityDistribution.map((c: any) => ({
        city: c.city,
        venueCount: Number(c.venueCount),
      })),
      facilitiesOverview: {
        totalFacilities: Number(facilityStats[0]?.totalFacilities || 0),
        floodlit: Number(facilityStats[0]?.floodlitVenues || 0),
        parking: Number(facilityStats[0]?.parkingVenues || 0),
        changingRooms: Number(facilityStats[0]?.changingRoomVenues || 0),
      },
    };
  }

  /**
   * Get team performance metrics (matches, wins, losses, win rate)
   */
  async getTeamStatistics(teamId: string): Promise<any> {
    const team = await this.dataSource.query('SELECT id, team_name, sport_type FROM teams WHERE id = ?', [
      teamId,
    ]);

    if (!team || team.length === 0) {
      throw new NotFoundException(`Team with ID ${teamId} not found`);
    }

    const [statsResult, recentMatches] = await Promise.all([
      this.dataSource.query(`
        SELECT 
          COUNT(*) as totalMatches,
          SUM(CASE WHEN m.match_status = 'COMPLETED' THEN 1 ELSE 0 END) as completedMatches,
          SUM(CASE WHEN m.winner_team_id = ? THEN 1 ELSE 0 END) as wins,
          SUM(CASE WHEN m.match_status = 'COMPLETED' AND m.winner_team_id IS NOT NULL AND m.winner_team_id != ? THEN 1 ELSE 0 END) as losses,
          SUM(CASE WHEN m.match_status = 'COMPLETED' AND m.winner_team_id IS NULL THEN 1 ELSE 0 END) as draws
        FROM matches m
        WHERE m.home_team_id = ? OR m.away_team_id = ?
      `, [teamId, teamId, teamId, teamId]),
      this.dataSource.query(`
        SELECT 
          m.id,
          m.scheduled_start_time as matchDate,
          m.match_status as status,
          ht.team_name as homeTeam,
          at.team_name as awayTeam,
          wt.team_name as winnerTeam,
          s.home_team_score_display as homeScore,
          s.away_team_score_display as awayScore
        FROM matches m
        LEFT JOIN teams ht ON m.home_team_id = ht.id
        LEFT JOIN teams at ON m.away_team_id = at.id
        LEFT JOIN teams wt ON m.winner_team_id = wt.id
        LEFT JOIN match_scores s ON m.id = s.match_id
        WHERE m.home_team_id = ? OR m.away_team_id = ?
        ORDER BY m.scheduled_start_time DESC
        LIMIT 5
      `, [teamId, teamId]),
    ]);

    const totalMatches = Number(statsResult[0]?.totalMatches || 0);
    const completedMatches = Number(statsResult[0]?.completedMatches || 0);
    const wins = Number(statsResult[0]?.wins || 0);
    const losses = Number(statsResult[0]?.losses || 0);
    const draws = Number(statsResult[0]?.draws || 0);
    const winRate = completedMatches > 0 ? Number(((wins / completedMatches) * 100).toFixed(1)) : 0;

    return {
      team: team[0],
      performance: {
        totalMatches,
        completedMatches,
        wins,
        losses,
        draws,
        winRatePercentage: winRate,
      },
      recentMatches,
    };
  }

  /**
   * Get player athletic profile statistics
   */
  async getPlayerStatistics(userId: string): Promise<any> {
    const user = await this.dataSource.query(
      'SELECT id, full_name, profile_image_url FROM users WHERE id = ?',
      [userId],
    );

    if (!user || user.length === 0) {
      throw new NotFoundException(`Player with ID ${userId} not found`);
    }

    const [teamsJoined, interests, matchesCountResult] = await Promise.all([
      this.dataSource.query(`
        SELECT t.id, t.team_name as teamName, t.sport_type as sportType, tm.member_role as role
        FROM team_members tm
        JOIN teams t ON tm.team_id = t.id
        WHERE tm.user_id = ?
      `, [userId]),
      this.dataSource.query(`
        SELECT sport_type as sportType, skill_level as skillLevel
        FROM user_sports_interests
        WHERE user_id = ?
      `, [userId]),
      this.dataSource.query(`
        SELECT COUNT(DISTINCT m.id) as totalGames
        FROM matches m
        JOIN team_members tm ON (m.home_team_id = tm.team_id OR m.away_team_id = tm.team_id)
        WHERE tm.user_id = ?
      `, [userId]),
    ]);

    return {
      player: user[0],
      sportsInterests: interests,
      teams: teamsJoined,
      totalGamesInvolved: Number(matchesCountResult[0]?.totalGames || 0),
    };
  }
}

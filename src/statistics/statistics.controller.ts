import {
  Controller,
  Get,
  Param,
  UseGuards,
} from '@nestjs/common';
import { OptionalJwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser } from '../common/auth.types';
import { CurrentUser } from '../common/current-user.decorator';
import { StatisticsService } from './statistics.service';

@Controller('statistics')
export class StatisticsController {
  constructor(private readonly statisticsService: StatisticsService) {}

  /**
   * GET /api/v1/statistics/overview
   * Platform totals for the mobile statistics screen; the admin dashboard also gets the moderation queue (FR-30, UC-17)
   */
  @Get('overview')
  @UseGuards(OptionalJwtAuthGuard)
  getOverview(@CurrentUser() viewer?: AuthUser) {
    return this.statisticsService.getOverview(Boolean(viewer?.roles.includes('admin')));
  }

  /**
   * GET /api/v1/statistics/matches
   * Sports breakdown & recent match performance metrics
   */
  @Get('matches')
  getMatchStatistics() {
    return this.statisticsService.getMatchStatistics();
  }

  /**
   * GET /api/v1/statistics/venues
   * Venue hosting frequency, city distribution, and facility metrics
   */
  @Get('venues')
  getVenueStatistics() {
    return this.statisticsService.getVenueStatistics();
  }

  /**
   * GET /api/v1/statistics/teams/:id
   * Performance analytics for a specific team (win rate, head-to-head)
   */
  @Get('teams/:id')
  getTeamStatistics(@Param('id') id: string) {
    return this.statisticsService.getTeamStatistics(id);
  }

  /**
   * GET /api/v1/statistics/players/:id
   * Individual player participation & team metrics
   */
  @Get('players/:id')
  getPlayerStatistics(@Param('id') id: string) {
    return this.statisticsService.getPlayerStatistics(id);
  }
}

import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Put,
  Param,
  Delete,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/auth.types';
import { RolesGuard } from '../common/roles.guard';
import { Roles } from '../common/roles.decorator';
import { MatchesService } from './matches.service';
import { MatchesGateway } from './matches.gateway';
import { CreateMatchDto } from './dto/create-match.dto';
import { UpdateMatchStatusDto } from './dto/update-match-status.dto';
import { UpdateScoreDto } from './dto/update-score.dto';
import { MatchQueryDto } from './dto/match-query.dto';

@Controller('matches')
export class MatchesController {
  constructor(
    private readonly matchesService: MatchesService,
    private readonly matchesGateway: MatchesGateway,
  ) {}

  /**
   * POST /api/v1/matches
   * Schedule a new match at a venue
   */
  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer')
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthUser, @Body() createMatchDto: CreateMatchDto) {
    return this.matchesService.create(createMatchDto, user.id);
  }

  /**
   * GET /api/v1/matches/live
   * Get all live matches with real-time score display
   */
  @Get('live')
  findLiveMatches() {
    return this.matchesService.findLiveMatches();
  }

  /**
   * GET /api/v1/matches
   * Get all matches with optional filters (status, tournament, team, venue, date)
   */
  @Get()
  findAll(@Query() query: MatchQueryDto) {
    return this.matchesService.findAll(query);
  }

  /**
   * GET /api/v1/matches/:id
   * Get full details of a specific match (scorecard, teams, venue)
   */
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.matchesService.findOne(id);
  }

  /**
   * PATCH /api/v1/matches/:id/status
   * Update match lifecycle state (SCHEDULED -> LIVE -> COMPLETED)
   */
  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer')
  async updateStatus(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() updateDto: UpdateMatchStatusDto,
  ) {
    const updatedMatch = await this.matchesService.updateStatus(id, updateDto, user.id);
    // Broadcast status change via WebSocket
    this.matchesGateway.broadcastStatusUpdate(id, updatedMatch);
    return updatedMatch;
  }

  /**
   * PUT /api/v1/matches/:id/score
   * Update current score display and ball-by-ball JSON
   */
  @Put(':id/score')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer')
  async updateScore(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() scoreDto: UpdateScoreDto,
  ) {
    const updatedScore = await this.matchesService.updateScore(id, scoreDto, user.id);
    // Broadcast score change via WebSocket to all spectators
    this.matchesGateway.broadcastScoreUpdate(id, updatedScore);
    return updatedScore;
  }

  /**
   * POST /api/v1/matches/:id/verify-result
   * Participating Team Manager confirms or disputes a completed match result
   */
  @Post(':id/verify-result')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('team_manager')
  @HttpCode(HttpStatus.OK)
  async verifyMatchResult(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { action: 'CONFIRMED' | 'DISPUTED'; notes?: string },
  ) {
    const action = body?.action === 'DISPUTED' ? 'DISPUTED' : 'CONFIRMED';
    const updatedMatch = await this.matchesService.verifyMatchResult(
      id,
      user.id,
      action,
      body?.notes,
    );
    if (updatedMatch.score) {
      this.matchesGateway.broadcastScoreUpdate(id, updatedMatch.score);
    }
    this.matchesGateway.broadcastStatusUpdate(id, updatedMatch);
    return updatedMatch;
  }

  /**
   * DELETE /api/v1/matches/:id
   * Delete or cancel a match
   */
  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer', 'admin')
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const isAdmin = user.roles.includes('admin');
    return this.matchesService.remove(id, user.id, isAdmin);
  }
}

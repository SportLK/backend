import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { MatchesGateway } from '../matches/matches.gateway';
import { NotInProductionGuard } from '../common/production.guard';
import { TournamentsService } from './tournaments.service';
import { JwtAuthGuard, OptionalJwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/auth.types';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import {
  CreateTournamentDto,
  UpdateTournamentDto,
  QueryTournamentsDto,
  RegisterTeamDto,
  UpdateRegistrationStatusDto,
  GenerateBracketDto,
  UpdateBracketMatchDto,
  CreateTournamentReportDto,
} from './dto';

@Controller('tournaments')
export class TournamentsController {
  constructor(
    private readonly tournamentsService: TournamentsService,
    private readonly matchesGateway: MatchesGateway,
  ) {}

  // =========================================================================
  // 1. TOURNAMENT CRUD & SEARCH
  // =========================================================================

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer')
  @HttpCode(HttpStatus.CREATED)
  createTournament(@CurrentUser() user: AuthUser, @Body() dto: CreateTournamentDto) {
    return this.tournamentsService.createTournament(user.id, dto);
  }

  @Get()
  findAll(@Query() query: QueryTournamentsDto) {
    return this.tournamentsService.findAll(query);
  }

  @Get('workspace/mine')
  @UseGuards(JwtAuthGuard)
  getOrganizerWorkspace(@CurrentUser() user: AuthUser) {
    return this.tournamentsService.getOrganizerWorkspace(user.id);
  }

  @Get('registrations/mine')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('team_manager')
  getMyTeamRegistrations(@CurrentUser() user: AuthUser) {
    return this.tournamentsService.getManagerRegistrations(user.id);
  }

  @Post('seed-demo')
  @UseGuards(JwtAuthGuard, RolesGuard, NotInProductionGuard)
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  seedDemoData() {
    return this.tournamentsService.seedDemoData();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.tournamentsService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer', 'admin')
  updateTournament(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateTournamentDto,
  ) {
    const isAdmin = user.roles.includes('admin');
    return this.tournamentsService.updateTournament(id, user.id, dto, isAdmin);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  deleteTournament(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const isAdmin = user.roles.includes('admin');
    return this.tournamentsService.deleteTournament(id, user.id, isAdmin);
  }

  // =========================================================================
  // 2. REGISTRATIONS
  // =========================================================================

  @Post(':id/register')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('team_manager')
  @HttpCode(HttpStatus.CREATED)
  registerTeam(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: RegisterTeamDto,
  ) {
    return this.tournamentsService.registerTeam(id, user.id, dto);
  }

  @Get(':id/registrations')
  @UseGuards(OptionalJwtAuthGuard)
  listRegistrations(@Param('id') id: string, @CurrentUser() viewer?: AuthUser) {
    return this.tournamentsService.listRegistrations(id, viewer);
  }

  @Patch(':id/registrations/:regId')
  @UseGuards(JwtAuthGuard)
  updateRegistrationStatus(
    @Param('id') id: string,
    @Param('regId') regId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateRegistrationStatusDto,
  ) {
    const isAdmin = user.roles.includes('admin');
    return this.tournamentsService.updateRegistrationStatus(id, regId, user.id, dto, isAdmin);
  }

  // =========================================================================
  // 3. BRACKETS, SCHEDULES & PROGRESSION
  // =========================================================================

  @Post(':id/generate-bracket')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer', 'admin')
  generateBracket(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: GenerateBracketDto,
  ) {
    const isAdmin = user.roles.includes('admin');
    return this.tournamentsService.generateBracket(id, user.id, dto, isAdmin);
  }

  @Get(':id/bracket')
  getBracketTree(@Param('id') id: string) {
    return this.tournamentsService.getBracketTree(id);
  }

  @Patch(':id/bracket/:bracketId/winner')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('organizer', 'admin')
  async advanceMatchWinner(
    @Param('id') id: string,
    @Param('bracketId') bracketId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateBracketMatchDto,
  ) {
    const isAdmin = user.roles.includes('admin');
    const result = await this.tournamentsService.advanceMatchWinner(id, bracketId, dto.winnerTeamId, user.id, isAdmin);
    if (result.matchId) await this.matchesGateway.broadcastMatch(result.matchId);
    return result;
  }

  @Get(':id/schedules')
  getSchedules(@Param('id') id: string) {
    return this.tournamentsService.getSchedules(id);
  }

  // =========================================================================
  // 4. TOURNAMENT REPORTS (USER INITIATED)
  // =========================================================================

  @Post(':id/reports')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createReport(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTournamentReportDto,
  ) {
    return this.tournamentsService.createReport(id, user.id, dto);
  }
}


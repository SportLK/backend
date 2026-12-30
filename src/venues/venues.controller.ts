import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, OptionalJwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/roles.guard';
import { Roles } from '../common/roles.decorator';
import { VenuesService } from './venues.service';
import { AuthUser } from '../common/auth.types';
import { CurrentUser } from '../common/current-user.decorator';
import { UpdateVenueDto } from './dto/update-venue.dto';
import { CreateVenueDto } from './dto/create-venue.dto';
import { NearbyVenuesQueryDto } from './dto/nearby-venues-query.dto';

@Controller('venues')
export class VenuesController {
  constructor(private readonly venuesService: VenuesService) {}

  /**
   * POST /api/v1/venues
   * Admin adds a new venue with facilities & GPS coordinates
   */
  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  create(@Body() createVenueDto: CreateVenueDto) {
    return this.venuesService.create(createVenueDto);
  }

  /**
   * GET /api/v1/venues/nearby
   * Player location-based nearby grounds search (Haversine spherical radius)
   */
  @Get('nearby')
  findNearby(@Query() query: NearbyVenuesQueryDto) {
    return this.venuesService.findNearby(query);
  }

  /**
   * GET /api/v1/venues
   * Get all active venues. An admin can add includeInactive=true to manage deactivated ones.
   */
  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  findAll(
    @Query('sportType') sportType?: string,
    @Query('city') city?: string,
    @Query('includeInactive') includeInactive?: string,
    @CurrentUser() viewer?: AuthUser,
  ) {
    const showInactive = includeInactive === 'true' && Boolean(viewer?.roles.includes('admin'));
    return this.venuesService.findAll(sportType, city, showInactive);
  }

  /**
   * GET /api/v1/venues/:id
   * Get single venue details with sports facilities
   */
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.venuesService.findOne(id);
  }

  /**
   * PATCH /api/v1/venues/:id
   * Update venue details (Admin)
   */
  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  update(
    @Param('id') id: string,
    @Body() updateVenueDto: UpdateVenueDto,
  ) {
    return this.venuesService.update(id, updateVenueDto);
  }

  /**
   * DELETE /api/v1/venues/:id
   * Deactivate a venue (Admin)
   */
  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  remove(@Param('id') id: string) {
    return this.venuesService.remove(id);
  }
}

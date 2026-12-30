import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, QueryRunner } from 'typeorm';
import { Venue } from '../database/entities/venue.entity';
import { VenueFacility } from '../database/entities/venue-facility.entity';
import { CreateFacilityDto } from './dto/create-facility.dto';
import { CreateVenueDto } from './dto/create-venue.dto';
import { UpdateVenueDto } from './dto/update-venue.dto';
import { NearbyVenuesQueryDto } from './dto/nearby-venues-query.dto';

@Injectable()
export class VenuesService {
  constructor(
    @InjectRepository(Venue)
    private readonly venueRepository: Repository<Venue>,
    @InjectRepository(VenueFacility)
    private readonly facilityRepository: Repository<VenueFacility>,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Create a new venue with spatial coordinates and facilities
   */
  async create(createVenueDto: CreateVenueDto): Promise<any> {
    const {
      venueName,
      addressLine,
      city,
      district,
      province,
      contactPhone,
      latitude,
      longitude,
      hourlyBaseRate,
      facilities,
    } = createVenueDto;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 1. Insert Venue with indexed WGS-84 coordinates (TiDB Cloud & MySQL compatible)
      const insertResult = await queryRunner.query(
        `INSERT INTO venues (
          venue_name,
          latitude,
          longitude,
          address_line,
          city,
          district,
          province,
          contact_phone,
          hourly_base_rate,
          is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          venueName,
          latitude,
          longitude,
          addressLine,
          city,
          district || null,
          province || null,
          contactPhone || null,
          hourlyBaseRate || 0.0,
        ],
      );

      const venueId = insertResult.insertId;

      // 2. Insert Facilities if provided
      await this.insertFacilities(queryRunner, venueId, facilities ?? []);

      await queryRunner.commitTransaction();

      return this.findOne(venueId.toString());
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private async insertFacilities(queryRunner: QueryRunner, venueId: string, facilities: CreateFacilityDto[]) {
    for (const fac of facilities) {
      await queryRunner.query(
        `INSERT INTO venue_facilities (
          venue_id, sport_type, court_or_pitch_count, has_floodlights, has_parking, has_changing_rooms
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          venueId,
          fac.sportType,
          fac.courtOrPitchCount || 1,
          fac.hasFloodlights ? 1 : 0,
          fac.hasParking ? 1 : 0,
          fac.hasChangingRooms ? 1 : 0,
        ],
      );
    }
  }

  /**
   * Find all active venues (for Organizers selecting venue or Admin catalog)
   */
  async findAll(sportType?: string, city?: string, includeInactive = false): Promise<any[]> {
    const rawVenues = await this.dataSource.query(
      `SELECT 
        v.id,
        v.venue_name as venueName,
        v.address_line as addressLine,
        v.city,
        v.district,
        v.province,
        v.contact_phone as contactPhone,
        v.hourly_base_rate as hourlyBaseRate,
        v.is_active as isActive,
        v.created_at as createdAt,
        v.longitude as longitude,
        v.latitude as latitude
      FROM venues v
      WHERE ${includeInactive ? '1 = 1' : 'v.is_active = 1'}
      ${city ? 'AND v.city = ?' : ''}
      ORDER BY v.venue_name ASC`,
      city ? [city] : [],
    );

    // Fetch facilities for each venue
    const venueIds = rawVenues.map((v) => v.id);
    let facilitiesByVenue: Record<string, VenueFacility[]> = {};

    if (venueIds.length > 0) {
      const allFacilities = await this.facilityRepository
        .createQueryBuilder('f')
        .where('f.venue_id IN (:...ids)', { ids: venueIds })
        .getMany();

      facilitiesByVenue = allFacilities.reduce((acc, fac) => {
        acc[fac.venueId] = acc[fac.venueId] || [];
        acc[fac.venueId].push(fac);
        return acc;
      }, {} as Record<string, VenueFacility[]>);
    }

    let results = rawVenues.map((v) => ({
      ...v,
      id: String(v.id),
      isActive: Boolean(v.isActive),
      hourlyBaseRate: Number(v.hourlyBaseRate),
      latitude: Number(v.latitude),
      longitude: Number(v.longitude),
      facilities: facilitiesByVenue[v.id] || [],
    }));

    // Filter by sportType if requested
    if (sportType) {
      results = results.filter((v) =>
        v.facilities.some((f) => f.sportType === sportType),
      );
    }

    return results;
  }

  /**
   * Geospatial Nearby Search using standard SQL Haversine spherical distance
   * Finds venues within radius (km) sorted from closest to farthest (TiDB & MySQL compatible)
   */
  async findNearby(query: NearbyVenuesQueryDto): Promise<any[]> {
    const { latitude, longitude, radiusInKm = 15, sportType, city } = query;
    const radiusInMeters = radiusInKm * 1000;

    // Bounding-box pre-filter allows the (is_active, latitude, longitude) B-tree index to prune rows
    const latDelta = radiusInKm / 110.574;
    const minLat = Math.max(-90, latitude - latDelta);
    const maxLat = Math.min(90, latitude + latDelta);
    const cosLat = Math.cos((latitude * Math.PI) / 180);

    let lngClause = '';
    const lngParams: number[] = [];
    if (Math.abs(cosLat) > 0.05) {
      const lngDelta = radiusInKm / (111.32 * Math.abs(cosLat));
      const minLng = longitude - lngDelta;
      const maxLng = longitude + lngDelta;
      if (minLng >= -180 && maxLng <= 180) {
        lngClause = 'AND v.longitude BETWEEN ? AND ?';
        lngParams.push(minLng, maxLng);
      }
    }

    const sql = `
      SELECT * FROM (
        SELECT
          v.id,
          v.venue_name as venueName,
          v.address_line as addressLine,
          v.city,
          v.district,
          v.province,
          v.contact_phone as contactPhone,
          v.hourly_base_rate as hourlyBaseRate,
          v.is_active as isActive,
          v.longitude as longitude,
          v.latitude as latitude,
          ROUND(
            6371000 * ACOS(
              LEAST(1.0, GREATEST(-1.0,
                COS(RADIANS(?)) * COS(RADIANS(v.latitude)) *
                COS(RADIANS(v.longitude) - RADIANS(?)) +
                SIN(RADIANS(?)) * SIN(RADIANS(v.latitude))
              ))
            )
          ) AS distanceMeters
        FROM venues v
        WHERE v.is_active = 1
          AND v.latitude BETWEEN ? AND ?
          ${lngClause}
          ${city ? 'AND v.city = ?' : ''}
      ) AS nearby
      WHERE nearby.distanceMeters <= ?
      ORDER BY nearby.distanceMeters ASC
    `;

    const params: any[] = [latitude, longitude, latitude, minLat, maxLat, ...lngParams];
    if (city) params.push(city);
    params.push(radiusInMeters);

    const rawVenues = await this.dataSource.query(sql, params);

    if (!rawVenues || rawVenues.length === 0) {
      return [];
    }

    // Attach facilities
    const venueIds = rawVenues.map((v) => v.id);
    const facilities = await this.facilityRepository
      .createQueryBuilder('f')
      .where('f.venue_id IN (:...ids)', { ids: venueIds })
      .getMany();

    const facilityMap = facilities.reduce((acc, fac) => {
      acc[fac.venueId] = acc[fac.venueId] || [];
      acc[fac.venueId].push(fac);
      return acc;
    }, {} as Record<string, VenueFacility[]>);

    let mapped = rawVenues.map((v) => ({
      ...v,
      id: String(v.id),
      isActive: Boolean(v.isActive),
      hourlyBaseRate: Number(v.hourlyBaseRate),
      latitude: Number(v.latitude),
      longitude: Number(v.longitude),
      distanceMeters: Number(v.distanceMeters),
      distanceKm: Number((Number(v.distanceMeters) / 1000).toFixed(2)),
      facilities: facilityMap[v.id] || [],
    }));

    if (sportType) {
      mapped = mapped.filter((v) =>
        v.facilities.some((f) => f.sportType === sportType),
      );
    }

    return mapped;
  }

  /**
   * Find single venue by ID with facilities
   */
  async findOne(id: string): Promise<any> {
    const rawVenue = await this.dataSource.query(
      `SELECT 
        v.id,
        v.venue_name as venueName,
        v.address_line as addressLine,
        v.city,
        v.district,
        v.province,
        v.contact_phone as contactPhone,
        v.hourly_base_rate as hourlyBaseRate,
        v.is_active as isActive,
        v.created_at as createdAt,
        v.longitude as longitude,
        v.latitude as latitude
      FROM venues v
      WHERE v.id = ?`,
      [id],
    );

    if (!rawVenue || rawVenue.length === 0) {
      throw new NotFoundException(`Venue with ID ${id} not found`);
    }

    const venue = rawVenue[0];
    const facilities = await this.facilityRepository.find({
      where: { venueId: id },
    });

    return {
      ...venue,
      id: String(venue.id),
      isActive: Boolean(venue.isActive),
      hourlyBaseRate: Number(venue.hourlyBaseRate),
      latitude: Number(venue.latitude),
      longitude: Number(venue.longitude),
      facilities,
    };
  }

  /**
   * Update venue details
   */
  async update(id: string, updateVenueDto: UpdateVenueDto): Promise<any> {
    await this.findOne(id); // Ensure exists

    const {
      venueName,
      addressLine,
      city,
      district,
      province,
      contactPhone,
      latitude,
      longitude,
      hourlyBaseRate,
      isActive,
      facilities,
    } = updateVenueDto;

    const updates: string[] = [];
    const params: any[] = [];

    if (venueName) { updates.push('venue_name = ?'); params.push(venueName); }
    if (addressLine) { updates.push('address_line = ?'); params.push(addressLine); }
    if (city) { updates.push('city = ?'); params.push(city); }
    if (district !== undefined) { updates.push('district = ?'); params.push(district); }
    if (province !== undefined) { updates.push('province = ?'); params.push(province); }
    if (contactPhone !== undefined) { updates.push('contact_phone = ?'); params.push(contactPhone); }
    if (hourlyBaseRate !== undefined) { updates.push('hourly_base_rate = ?'); params.push(hourlyBaseRate); }
    if (isActive !== undefined) { updates.push('is_active = ?'); params.push(isActive ? 1 : 0); }

    if (latitude !== undefined) {
      updates.push('latitude = ?');
      params.push(latitude);
    }
    if (longitude !== undefined) {
      updates.push('longitude = ?');
      params.push(longitude);
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      if (updates.length > 0) {
        await queryRunner.query(`UPDATE venues SET ${updates.join(', ')} WHERE id = ?`, [...params, id]);
      }
      if (facilities !== undefined) {
        await queryRunner.query('DELETE FROM venue_facilities WHERE venue_id = ?', [id]);
        await this.insertFacilities(queryRunner, id, facilities);
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    return this.findOne(id);
  }

  /**
   * Soft-delete venue (deactivate)
   */
  async remove(id: string): Promise<{ message: string }> {
    await this.findOne(id);
    await this.dataSource.query('UPDATE venues SET is_active = 0 WHERE id = ?', [id]);
    return { message: `Venue ${id} deactivated successfully` };
  }
}

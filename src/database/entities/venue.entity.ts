import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  OneToMany,
  Index,
} from 'typeorm';
import { VenueFacility } from './venue-facility.entity';
import { VenueBooking } from './venue-booking.entity';
import { Tournament } from './tournament.entity';

const numericTransformer = {
  to: (value: number | null | undefined) => value,
  from: (value: string | number | null | undefined) =>
    value === null || value === undefined ? 0 : Number(value),
};

@Entity('venues')
@Index('idx_venues_active_coords', ['isActive', 'latitude', 'longitude'])
export class Venue {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'venue_name', length: 150 })
  venueName: string;

  // Indexed WGS-84 coordinates (compatible with both TiDB Cloud and MySQL 8)
  @Column({
    name: 'latitude',
    type: 'decimal',
    precision: 10,
    scale: 7,
    default: 0.0,
    transformer: numericTransformer,
  })
  latitude: number;

  @Column({
    name: 'longitude',
    type: 'decimal',
    precision: 10,
    scale: 7,
    default: 0.0,
    transformer: numericTransformer,
  })
  longitude: number;

  @Column({ name: 'address_line', length: 255 })
  addressLine: string;

  @Column({ length: 100 })
  city: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  district: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  province: string;

  @Column({ name: 'contact_phone', type: 'varchar', length: 20, nullable: true })
  contactPhone: string;

  @Column({
    name: 'hourly_base_rate',
    type: 'decimal',
    precision: 10,
    scale: 2,
    default: 0.0,
  })
  hourlyBaseRate: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @OneToMany(() => VenueFacility, (facility) => facility.venue)
  facilities: VenueFacility[];

  @OneToMany(() => VenueBooking, (booking) => booking.venue)
  bookings: VenueBooking[];

  @OneToMany(() => Tournament, (tournament) => tournament.venue)
  tournaments: Tournament[];
}

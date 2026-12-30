import { Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { CreateFacilityDto } from './create-facility.dto';

/** Written out rather than derived from CreateVenueDto, whose default values would reset fields that were not sent. */
export class UpdateVenueDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(150) venueName?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255) addressLine?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) city?: string;
  @IsOptional() @IsString() @MaxLength(100) district?: string;
  @IsOptional() @IsString() @MaxLength(100) province?: string;
  @IsOptional() @IsString() @MaxLength(20) contactPhone?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(99999999) hourlyBaseRate?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;

  /** When present, replaces the venue's whole facility list. */
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CreateFacilityDto)
  facilities?: CreateFacilityDto[];
}

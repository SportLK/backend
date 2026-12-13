import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { buildDatabaseConfig } from './database/db-config';
import { MatchesModule } from './matches/matches.module';
import { StatisticsModule } from './statistics/statistics.module';
import { TeamsModule } from './teams/teams.module';
import { VenuesModule } from './venues/venues.module';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/common.module';
import { CommunityModule } from './community/community.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReportsModule } from './reports/reports.module';
import { RoleApplicationsModule } from './role-applications/role-applications.module';
import { UsersModule } from './users/users.module';
import { TournamentsModule } from './tournaments/tournaments.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'backend/.env'],
      validate: (config) => {
        if (config.NODE_ENV === 'production') {
          if (!config.JWT_ACCESS_SECRET || config.JWT_ACCESS_SECRET.length < 32) {
            throw new Error('Set JWT_ACCESS_SECRET to a random value of at least 32 characters.');
          }
          if (!config.JWT_REFRESH_SECRET || config.JWT_REFRESH_SECRET.length < 32) {
            throw new Error('Set JWT_REFRESH_SECRET to a separate random value of at least 32 characters.');
          }
        }
        return config;
      },
    }),
    TypeOrmModule.forRootAsync({
      useFactory: () => buildDatabaseConfig(),
    }),
    UsersModule,
    CommonModule,
    AuthModule,
    CommunityModule,
    RoleApplicationsModule,
    ReportsModule,
    NotificationsModule,
    TeamsModule,
    VenuesModule,
    MatchesModule,
    StatisticsModule,
    TournamentsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}

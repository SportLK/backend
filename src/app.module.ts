import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { jwtSecrets } from './config/jwt-secrets';
import { buildDatabaseConfig, connectDatabase } from './database/db-config';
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
        jwtSecrets(config);
        return config;
      },
    }),
    TypeOrmModule.forRootAsync({
      useFactory: () => buildDatabaseConfig(),
      dataSourceFactory: connectDatabase,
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

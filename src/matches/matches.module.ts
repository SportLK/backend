import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MatchesService } from './matches.service';
import { MatchesController } from './matches.controller';
import { MatchesGateway } from './matches.gateway';
import { Match } from '../database/entities/match.entity';
import { MatchScore } from '../database/entities/match-score.entity';
import { Tournament } from '../database/entities/tournament.entity';
import { ProgressionModule } from '../tournaments/bracket/progression.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    NotificationsModule,
    ProgressionModule,
    TypeOrmModule.forFeature([Match, MatchScore, Tournament]),
  ],
  controllers: [MatchesController],
  providers: [MatchesService, MatchesGateway],
  exports: [MatchesService, MatchesGateway],
})
export class MatchesModule {}

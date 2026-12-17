import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MatchesService } from './matches.service';
import { MatchesController } from './matches.controller';
import { MatchesGateway } from './matches.gateway';
import { Match } from '../database/entities/match.entity';
import { MatchScore } from '../database/entities/match-score.entity';
import { Tournament } from '../database/entities/tournament.entity';
import { TournamentBracket } from '../database/entities/tournament-bracket.entity';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    NotificationsModule,
    TypeOrmModule.forFeature([Match, MatchScore, Tournament, TournamentBracket]),
  ],
  controllers: [MatchesController],
  providers: [MatchesService, MatchesGateway],
  exports: [MatchesService, MatchesGateway],
})
export class MatchesModule {}

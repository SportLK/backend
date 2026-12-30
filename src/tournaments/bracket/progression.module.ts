import { Module } from '@nestjs/common';
import { NotificationsModule } from '../../notifications/notifications.module';
import { TournamentProgressionService } from './tournament-progression.service';

@Module({
  imports: [NotificationsModule],
  providers: [TournamentProgressionService],
  exports: [TournamentProgressionService],
})
export class ProgressionModule {}

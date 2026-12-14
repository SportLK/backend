import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Team } from '../database/entities/team.entity';
import { TeamMember } from '../database/entities/team-member.entity';
import { TeamInvitation } from '../database/entities/team-invitation.entity';
import { TeamChallenge } from '../database/entities/team-challenge.entity';
import { TeamReport } from '../database/entities/team-report.entity';
import { User } from '../database/entities/user.entity';
import { Match } from '../database/entities/match.entity';
import { NotificationsModule } from '../notifications/notifications.module';

import { TeamsService } from './teams.service';
import { TeamsController } from './teams.controller';
import { AdminTeamsController } from './admin-teams.controller';

@Module({
  imports: [
    NotificationsModule,
    TypeOrmModule.forFeature([
      Team,
      TeamMember,
      TeamInvitation,
      TeamChallenge,
      TeamReport,
      User,
      Match,
    ]),
  ],
  controllers: [TeamsController, AdminTeamsController],
  providers: [TeamsService],
  exports: [TeamsService],
})
export class TeamsModule {}

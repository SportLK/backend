import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { MatchesService } from './matches.service';
import { UpdateScoreDto } from './dto/update-score.dto';
import { UpdateMatchStatusDto } from './dto/update-match-status.dto';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class MatchesGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(MatchesGateway.name);

  constructor(private readonly matchesService: MatchesService) {}

  afterInit(server: Server) {
    this.logger.log('⚡ Matches & Live Scoring WebSocket Gateway initialized');
  }

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /**
   * Mobile Spectators / Players join a match room
   * Event: 'joinMatch' | Payload: { matchId: string }
   */
  @SubscribeMessage('joinMatch')
  async handleJoinMatch(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { matchId: string },
  ) {
    const roomName = `match_${data.matchId}`;
    await client.join(roomName);
    this.logger.log(`Client ${client.id} joined room ${roomName}`);

    // Fetch and return current match details and score immediately to the joining client
    try {
      const match = await this.matchesService.findOne(data.matchId);
      client.emit('matchData', match);
    } catch (error) {
      client.emit('error', { message: error.message });
    }

    return { event: 'joined', matchId: data.matchId };
  }

  /**
   * Mobile Spectators leave match room
   * Event: 'leaveMatch' | Payload: { matchId: string }
   */
  @SubscribeMessage('leaveMatch')
  async handleLeaveMatch(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { matchId: string },
  ) {
    const roomName = `match_${data.matchId}`;
    await client.leave(roomName);
    this.logger.log(`Client ${client.id} left room ${roomName}`);
    return { event: 'left', matchId: data.matchId };
  }

  /**
   * Unauthenticated socket score mutations are blocked; organizers must use PUT /matches/:id/score
   */
  @SubscribeMessage('updateScore')
  async handleUpdateScore(
    @ConnectedSocket() client: Socket,
    @MessageBody() _data: { matchId: string; score: UpdateScoreDto },
  ) {
    const message = 'Only authenticated tournament organizers may update scores via PUT /matches/:id/score';
    client.emit('error', { message });
    return { status: 'ERROR', message };
  }

  /**
   * Unauthenticated socket status mutations are blocked; organizers must use PATCH /matches/:id/status
   */
  @SubscribeMessage('updateMatchStatus')
  async handleUpdateMatchStatus(
    @ConnectedSocket() client: Socket,
    @MessageBody() _data: { matchId: string; statusDto: UpdateMatchStatusDto },
  ) {
    const message = 'Only authenticated tournament organizers may update match status via PATCH /matches/:id/status';
    client.emit('error', { message });
    return { status: 'ERROR', message };
  }

  /**
   * Broadcast helper for HTTP Controller updates
   */
  broadcastScoreUpdate(matchId: string, scoreData: any) {
    if (this.server) {
      const roomName = `match_${matchId}`;
      this.server.to(roomName).emit('scoreUpdated', {
        matchId,
        score: scoreData,
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Broadcast helper for HTTP Controller status updates
   */
  broadcastStatusUpdate(matchId: string, matchData: any) {
    if (this.server) {
      const roomName = `match_${matchId}`;
      this.server.to(roomName).emit('matchStatusChanged', {
        matchId,
        match: matchData,
        timestamp: new Date().toISOString(),
      });
    }
  }
}

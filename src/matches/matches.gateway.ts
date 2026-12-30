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
import { HttpException, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { MatchesService } from './matches.service';
import { UpdateScoreDto } from './dto/update-score.dto';
import { UpdateMatchStatusDto } from './dto/update-match-status.dto';

// Allowed origins are set for the whole server in CorsIoAdapter.
@WebSocketGateway()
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
    this.logger.debug(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`Client disconnected: ${client.id}`);
  }

  /**
   * Mobile Spectators / Players join a match room
   * Event: 'joinMatch' | Payload: { matchId: string }
   */
  @SubscribeMessage('joinMatch')
  async handleJoinMatch(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
    const matchId = this.readMatchId(data);
    if (!matchId) {
      client.emit('error', { message: 'joinMatch needs a matchId' });
      return { event: 'joinRejected', data: { reason: 'matchId is required' } };
    }
    await client.join(`match_${matchId}`);

    // Send the current state straight away, so a client that reconnects catches up on missed updates.
    try {
      client.emit('matchData', await this.matchesService.findOne(matchId));
    } catch (error) {
      const message = error instanceof HttpException ? error.message : 'Match details are unavailable right now';
      client.emit('error', { message });
    }
    return { event: 'joined', data: { matchId } };
  }

  /**
   * Mobile Spectators leave match room
   * Event: 'leaveMatch' | Payload: { matchId: string }
   */
  @SubscribeMessage('leaveMatch')
  async handleLeaveMatch(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
    const matchId = this.readMatchId(data);
    if (matchId) await client.leave(`match_${matchId}`);
    return { event: 'left', data: { matchId } };
  }

  private readMatchId(data: unknown): string | null {
    const id = (data as { matchId?: unknown } | null | undefined)?.matchId;
    return (typeof id === 'string' || typeof id === 'number') && /^\d+$/.test(String(id)) ? String(id) : null;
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
      this.server.emit('scoreUpdated', {
        matchId,
        score: scoreData,
        timestamp: new Date().toISOString(),
      });
    }
  }

  /** Loads a match and announces its new status. Used when a result comes from the bracket. */
  async broadcastMatch(matchId: string): Promise<void> {
    this.broadcastStatusUpdate(matchId, await this.matchesService.findOne(matchId));
  }

  /**
   * Broadcast helper for HTTP Controller status updates
   */
  broadcastStatusUpdate(matchId: string, matchData: any) {
    if (this.server) {
      this.server.emit('matchStatusChanged', {
        matchId,
        match: matchData,
        timestamp: new Date().toISOString(),
      });
    }
  }
}

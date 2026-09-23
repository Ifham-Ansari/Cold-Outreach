import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, type OnGatewayDisconnect, type OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service.js';
import { allowedOrigins } from '../common/origins.js';
import { CampaignEvents } from './campaign-events.js';

/**
 * Pushes campaign progress to the dashboard as it happens, so the dashboard
 * never has to ask. WebSocket only: Socket.IO's HTTP long-polling fallback is off.
 *
 * Events: `campaign` (a CampaignUpdate) and `campaign:log` ({ campaignId, entry }).
 */
@WebSocketGateway({ cors: { origin: allowedOrigins() }, transports: ['websocket'] })
export class CampaignsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger('Socket');
  private server: Server | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly events: CampaignEvents,
  ) {}

  afterInit(server: Server) {
    this.server = server;
    // The same sign-in token as the HTTP API. A rejected socket gets `connect_error` "unauthorized".
    server.use((socket, next) => {
      const token: unknown = socket.handshake.auth?.token;
      if (typeof token === 'string' && this.auth.verify(`Bearer ${token}`)) return next();
      this.logger.warn(`Rejected a socket without a valid sign-in token (${socket.handshake.address})`);
      next(new Error('unauthorized'));
    });
    this.events.on('update', (campaign) => server.emit('campaign', campaign));
    this.events.on('log', (event) => server.emit('campaign:log', event));
  }

  handleConnection(socket: Socket) {
    this.logger.log(`Dashboard connected (${socket.id}, ${this.server?.engine.clientsCount ?? 1} open)`);
  }

  handleDisconnect(socket: Socket) {
    this.logger.log(`Dashboard disconnected (${socket.id})`);
  }
}

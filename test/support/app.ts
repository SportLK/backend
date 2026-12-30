import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';

export interface Account {
  id: string;
  email: string;
  password: string;
  token: string;
  refreshToken: string;
}

let sequence = 0;
/** Unique per process and per call, so spec files can share one database. */
export const unique = (prefix: string) =>
  `${prefix}-${process.pid}-${Date.now().toString(36)}-${(sequence += 1)}`;

export class TestApp {
  private constructor(
    readonly app: INestApplication,
    readonly db: DataSource,
    readonly url: string,
  ) {}

  static async start(): Promise<TestApp> {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = configureApp(module.createNestApplication({ logger: ['error'] }));
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    return new TestApp(app, app.get(DataSource), `http://127.0.0.1:${port}`);
  }

  stop() {
    return this.app.close();
  }

  api(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, token?: string) {
    const req = request(this.url)[method](`/api/v1${path}`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  async register(displayName = 'Test Player'): Promise<Account> {
    const email = `${unique('user')}@example.com`;
    const password = 'Password-123';
    const res = await this.api('post', '/auth/register').send({ email, password, displayName });
    if (res.status !== 201) throw new Error(`register failed: ${res.status} ${res.text}`);
    return { id: res.body.user.id, email, password, token: res.body.accessToken, refreshToken: res.body.refreshToken };
  }

  async admin(): Promise<Account> {
    const email = process.env.ADMIN_EMAIL!;
    const password = process.env.ADMIN_PASSWORD!;
    const res = await this.api('post', '/auth/login').send({ email, password });
    return { id: res.body.user.id, email, password, token: res.body.accessToken, refreshToken: res.body.refreshToken };
  }

  async organizer(name = 'Test Organizer') {
    const account = await this.register(name);
    await this.db.query('UPDATE users SET is_tournament_organizer = 1 WHERE id = ?', [account.id]);
    return account;
  }

  async manager(name = 'Test Manager') {
    const account = await this.register(name);
    await this.db.query('UPDATE users SET is_team_manager = 1 WHERE id = ?', [account.id]);
    return account;
  }

  async team(manager: Account, sportType = 'FUTSAL') {
    const res = await this.api('post', '/teams', manager.token).send({
      managerId: manager.id,
      teamName: unique('Team'),
      sportType,
      primaryLocationCity: 'Colombo',
    });
    if (res.status !== 201) throw new Error(`team failed: ${res.status} ${res.text}`);
    return res.body as { id: string; teamName: string };
  }

  async tournament(organizer: Account, overrides: Record<string, unknown> = {}) {
    const res = await this.api('post', '/tournaments', organizer.token).send({
      tournamentName: unique('Cup'),
      sportType: 'FUTSAL',
      tournamentFormat: 'KNOCKOUT_SINGLE',
      minParticipatingTeams: 2,
      maxParticipatingTeams: 32,
      startDate: '2030-01-10',
      endDate: '2030-01-20',
      ...overrides,
    });
    if (res.status !== 201) throw new Error(`tournament failed: ${res.status} ${res.text}`);
    return res.body as { id: string };
  }

  /** Creates a tournament with `count` confirmed teams and returns the team ids. */
  async filledTournament(organizer: Account, manager: Account, count: number, overrides: Record<string, unknown> = {}) {
    const tournament = await this.tournament(organizer, overrides);
    const teamIds: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const team = await this.team(manager);
      const res = await this.api('post', `/tournaments/${tournament.id}/register`, manager.token).send({ teamId: team.id });
      if (res.status !== 201) throw new Error(`registration failed: ${res.status} ${res.text}`);
      teamIds.push(String(team.id));
    }
    return { id: tournament.id, teamIds };
  }

  async rounds(tournamentId: string): Promise<any[]> {
    const res = await this.api('get', `/tournaments/${tournamentId}/bracket`);
    return res.body.rounds;
  }

  async status(tournamentId: string): Promise<string> {
    const [row] = await this.db.query('SELECT tournament_status s FROM tournaments WHERE id = ?', [tournamentId]);
    return row.s;
  }
}

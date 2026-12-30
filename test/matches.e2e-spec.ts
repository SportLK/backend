import { io, Socket } from 'socket.io-client';
import { Account, TestApp } from './support/app';

const next = <T = any>(socket: Socket, event: string, ms = 5000) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms}ms`)), ms);
  socket.once(event, (payload: T) => { clearTimeout(timer); resolve(payload); });
});

describe('matches and live scoring', () => {
  let t: TestApp;
  let organizer: Account;
  let manager: Account;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await TestApp.start();
    [organizer, manager] = await Promise.all([t.organizer(), t.manager()]);
  });
  afterEach(() => { sockets.splice(0).forEach((s) => s.disconnect()); });
  afterAll(() => t.stop());

  const connect = async (opts = {}) => {
    const socket = io(t.url, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
    sockets.push(socket);
    await next(socket, 'connect');
    return socket;
  };
  const started = async (count = 4) => {
    const event = await t.filledTournament(organizer, manager, count);
    await t.api('post', `/tournaments/${event.id}/generate-bracket`, organizer.token).send({}).expect(201);
    const { body: matches } = await t.api('get', `/tournaments/${event.id}/schedules`);
    return { ...event, matches };
  };
  const setStatus = (id: string, body: object, token = organizer.token) => t.api('patch', `/matches/${id}/status`, token).send(body);

  it('delivers one score event per update to every spectator and stores the score', async () => {
    const { matches: [match] } = await started();
    const spectators = await Promise.all([connect(), connect()]);
    for (const s of spectators) {
      const data = next(s, 'matchData');
      s.emit('joinMatch', { matchId: match.id });
      expect((await data).id).toBe(match.id);
    }
    await setStatus(match.id, { matchStatus: 'LIVE' }).expect(200);
    const counts = [0, 0];
    spectators.forEach((s, i) => s.on('scoreUpdated', (p) => { if (p.matchId === match.id) counts[i] += 1; }));
    const received = Promise.all(spectators.map((s) => next(s, 'scoreUpdated')));
    await t.api('put', `/matches/${match.id}/score`, organizer.token).send({ homeTeamScoreDisplay: '2', awayTeamScoreDisplay: '1' }).expect(200);
    for (const payload of await received) {
      expect(payload).toMatchObject({ matchId: match.id, score: { homeTeamScoreDisplay: '2', awayTeamScoreDisplay: '1' } });
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(counts).toEqual([1, 1]);
    const [row] = await t.db.query('SELECT home_team_score_display h FROM match_scores WHERE match_id = ?', [match.id]);
    expect(row.h).toBe('2');
  });

  it('gives a reconnecting spectator the current score', async () => {
    const { matches: [match] } = await started();
    const first = await connect();
    first.emit('joinMatch', { matchId: match.id });
    await next(first, 'matchData');
    first.disconnect();
    await t.api('put', `/matches/${match.id}/score`, organizer.token).send({ homeTeamScoreDisplay: '7' }).expect(200);
    const again = await connect();
    const data = next(again, 'matchData');
    again.emit('joinMatch', { matchId: match.id });
    expect((await data).score.homeTeamScoreDisplay).toBe('7');
  });

  it('survives malformed socket messages and refuses score changes over the socket', async () => {
    const { matches: [match] } = await started();
    const socket = await connect();
    for (const bad of [null, undefined, 5, {}, { matchId: { a: 1 } }]) {
      const error = Promise.race([next(socket, 'error'), next(socket, 'exception')]);
      socket.emit('joinMatch', bad);
      expect(JSON.stringify(await error)).not.toContain('Internal server error');
    }
    const refused = next(socket, 'error');
    socket.emit('updateScore', { matchId: match.id, score: { homeTeamScoreDisplay: '99' } });
    expect((await refused).message).toContain('organizers');
    const { body } = await t.api('get', `/matches/${match.id}`);
    expect(body.score.homeTeamScoreDisplay).toBe('0');
  });

  it('finishing the final through the live scorer completes the tournament', async () => {
    const { id, matches: [match] } = await started(2);
    await setStatus(match.id, { matchStatus: 'LIVE' }).expect(200);
    const socket = await connect();
    const event = next(socket, 'matchStatusChanged');
    await setStatus(match.id, { matchStatus: 'COMPLETED', winnerTeamId: String(match.homeTeamId), homeTeamScoreDisplay: '3', awayTeamScoreDisplay: '1' }).expect(200);
    expect((await event).match).toMatchObject({ matchStatus: 'COMPLETED', score: { homeTeamScoreDisplay: '3' } });
    expect(await t.status(id)).toBe('COMPLETED');
  });

  it('tells spectators when the organizer crowns a winner from the bracket', async () => {
    const { id } = await started();
    const [node] = (await t.rounds(id))[0].matches;
    const socket = await connect();
    const event = next(socket, 'matchStatusChanged');
    await t.api('patch', `/tournaments/${id}/bracket/${node.bracketId}/winner`, organizer.token).send({ winnerTeamId: node.team1.id }).expect(200);
    expect(await event).toMatchObject({ matchId: node.match.id, match: { matchStatus: 'COMPLETED' } });
  });

  it('refuses results that would leave a knockout stuck, and nonsense transitions', async () => {
    const { matches: [match, other] } = await started();
    expect((await setStatus(match.id, { matchStatus: 'COMPLETED' })).status).toBe(400);
    expect((await setStatus(match.id, { matchStatus: 'COMPLETED', winnerTeamId: String(other.homeTeamId) })).status).toBe(400);
    await setStatus(match.id, { matchStatus: 'COMPLETED', winnerTeamId: String(match.homeTeamId) }).expect(200);
    expect((await setStatus(match.id, { matchStatus: 'SCHEDULED' })).status).toBe(400);
    expect((await setStatus(match.id, { matchStatus: 'LIVE' })).status).toBe(400);
  });

  it('accepts a draw in a round robin', async () => {
    const event = await t.filledTournament(organizer, manager, 3, { tournamentFormat: 'ROUND_ROBIN' });
    await t.api('post', `/tournaments/${event.id}/generate-bracket`, organizer.token).send({}).expect(201);
    const { body } = await t.api('get', `/tournaments/${event.id}/schedules`);
    for (const m of body) {
      expect(await t.status(event.id)).toBe('ONGOING');
      await setStatus(m.id, { matchStatus: 'COMPLETED', homeTeamScoreDisplay: '1', awayTeamScoreDisplay: '1' }).expect(200);
    }
    expect(await t.status(event.id)).toBe('COMPLETED');
  });

  it('validates a manually scheduled match', async () => {
    const event = await t.filledTournament(organizer, manager, 2);
    const outsider = await t.team(manager);
    const [homeTeamId, awayTeamId] = event.teamIds;
    const base = { tournamentId: event.id, homeTeamId, awayTeamId, scheduledStartTime: '2030-01-12T10:00:00.000Z' };
    const create = (o: object) => t.api('post', '/matches', organizer.token).send({ ...base, ...o });
    expect((await create({ awayTeamId: homeTeamId })).status).toBe(400);
    expect((await create({ awayTeamId: '99999999' })).status).toBe(404);
    expect((await create({ venueId: '99999999' })).status).toBe(404);
    expect((await create({ awayTeamId: outsider.id })).status).toBe(400);
    const ok = await create({});
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ scheduledStartTime: '2030-01-12T10:00:00.000Z', score: { homeTeamScoreDisplay: '0' } });
  });

  it('only lets the owner run a match, including a friendly with no tournament', async () => {
    const [intruder, a, b] = await Promise.all([t.organizer(), t.team(manager), t.team(manager)]);
    const friendly = await t.api('post', '/matches', organizer.token)
      .send({ homeTeamId: a.id, awayTeamId: b.id, sportType: 'FUTSAL', scheduledStartTime: '2030-01-12T10:00:00.000Z' });
    expect(friendly.status).toBe(201);
    const id = friendly.body.id;
    expect((await setStatus(id, { matchStatus: 'LIVE' }, intruder.token)).status).toBe(403);
    expect((await t.api('put', `/matches/${id}/score`, intruder.token).send({ homeTeamScoreDisplay: '9' })).status).toBe(403);
    expect((await t.api('delete', `/matches/${id}`, intruder.token)).status).toBe(403);
    await setStatus(id, { matchStatus: 'LIVE' }).expect(200);
    await t.api('delete', `/matches/${id}`, organizer.token).expect(200);
  });

  it('lets a participating manager verify a finished result only', async () => {
    const { matches: [match] } = await started();
    const verify = (body: object, token = manager.token) => t.api('post', `/matches/${match.id}/verify-result`, token).send(body);
    expect((await verify({ action: 'CONFIRMED' })).status).toBe(400);
    await setStatus(match.id, { matchStatus: 'COMPLETED', winnerTeamId: String(match.homeTeamId) }).expect(200);
    expect((await verify({ action: 'WHATEVER' })).status).toBe(400);
    expect((await verify({ action: 'CONFIRMED' }, (await t.manager()).token)).status).toBe(403);
    const ok = await verify({ action: 'DISPUTED', notes: 'Score was 2-2' });
    expect(ok.body.score.detailedScorecardJson).toMatchObject({ teamVerificationStatus: 'DISPUTED', verificationNotes: 'Score was 2-2' });
  });
});

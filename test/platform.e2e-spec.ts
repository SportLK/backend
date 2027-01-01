import { io } from 'socket.io-client';
import * as request from 'supertest';
import { TestApp, unique } from './support/app';

describe('venues, community, moderation and platform', () => {
  let t: TestApp;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());

  const venue = (o: object = {}) => ({
    venueName: unique('Arena'), addressLine: '1 Main St', city: 'Colombo', latitude: 6.9271, longitude: 79.8612,
    hourlyBaseRate: 2500, facilities: [{ sportType: 'FUTSAL', courtOrPitchCount: 2, hasParking: true }], ...o,
  });

  it('finds venues by distance with the TiDB-compatible Haversine query', async () => {
    const admin = await t.admin();
    // A spot in the Indian Ocean, so other spec files cannot add venues here.
    const near = await t.api('post', '/venues', admin.token).send(venue({ latitude: -30.0, longitude: 80.0 })).expect(201);
    const far = await t.api('post', '/venues', admin.token).send(venue({ latitude: -30.05, longitude: 80.0 })).expect(201);
    await t.api('post', '/venues', admin.token).send(venue({ latitude: -31.0, longitude: 80.0 })).expect(201);
    const res = await t.api('get', '/venues/nearby?latitude=-30&longitude=80&radiusInKm=10');
    expect(res.body.map((v: any) => String(v.id))).toEqual([String(near.body.id), String(far.body.id)]);
    expect(res.body[1].distanceKm).toBeCloseTo(5.56, 1);
    expect(res.body[0].latitude).toBe(-30);
    expect((await t.api('get', '/venues/nearby?latitude=-30&longitude=80&sportType=CRICKET')).body).toEqual([]);
    expect((await t.api('get', '/venues/nearby?latitude=999&longitude=80')).status).toBe(400);
  });

  it('validates and applies venue edits, including facilities', async () => {
    const admin = await t.admin();
    const { body: created } = await t.api('post', '/venues', admin.token).send(venue()).expect(201);
    const patch = (body: object) => t.api('patch', `/venues/${created.id}`, admin.token).send(body);
    expect((await patch({ latitude: 'north' })).status).toBe(400);
    expect((await patch({ hourlyBaseRate: -5 })).status).toBe(400);
    expect((await patch({ unknownField: 1 })).status).toBe(400);
    const res = await patch({ venueName: 'Renamed Arena', facilities: [{ sportType: 'CRICKET', courtOrPitchCount: 1 }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ venueName: 'Renamed Arena', hourlyBaseRate: 2500 });
    expect(res.body.facilities.map((f: any) => f.sportType)).toEqual(['CRICKET']);
  });

  it('lets an admin find and reactivate an inactive venue that the public cannot see', async () => {
    const admin = await t.admin();
    const { body: created } = await t.api('post', '/venues', admin.token).send(venue()).expect(201);
    await t.api('patch', `/venues/${created.id}`, admin.token).send({ isActive: false }).expect(200);
    const ids = async (path: string, token?: string) => (await t.api('get', path, token)).body.map((v: any) => String(v.id));
    expect(await ids('/venues')).not.toContain(String(created.id));
    expect(await ids('/venues?includeInactive=true')).not.toContain(String(created.id));
    expect(await ids('/venues?includeInactive=true', admin.token)).toContain(String(created.id));
    await t.api('patch', `/venues/${created.id}`, admin.token).send({ isActive: true }).expect(200);
    expect(await ids('/venues')).toContain(String(created.id));
  });

  it('runs posts, likes and comments, and hides moderated posts', async () => {
    const [author, reader, admin] = await Promise.all([t.register('Post Author'), t.register('Reader'), t.admin()]);
    const post = await t.api('post', '/community/posts', author.token).send({ body: 'Great match today' }).expect(201);
    const like = () => t.api('post', `/community/posts/${post.body.id}/like`, reader.token);
    expect((await like()).body).toEqual({ liked: true, likesCount: 1 });
    expect((await like()).body).toEqual({ liked: false, likesCount: 0 });
    await t.api('post', `/community/posts/${post.body.id}/comments`, reader.token).send({ body: 'Agreed!' }).expect(201);
    const comments = await t.api('get', `/community/posts/${post.body.id}/comments`, author.token);
    expect(comments.body).toMatchObject([{ body: 'Agreed!', author: 'Reader' }]);
    expect((await t.api('delete', `/community/posts/${post.body.id}`, reader.token)).status).toBe(403);
    await t.api('patch', `/community/posts/${post.body.id}/moderation`, admin.token).send({ status: 'hidden' }).expect(200);
    const feed = await t.api('get', '/community/posts', reader.token);
    expect(feed.body.some((p: any) => p.id === post.body.id)).toBe(false);
    expect((await t.api('post', '/community/posts', author.token).send({ body: 'x', communityId: 'missing' })).status).toBe(404);
  });

  it('stores hostile text as inert data', async () => {
    const user = await t.register("Robert'); DROP TABLE users;--");
    const body = `<script>alert(1)</script> ' OR 1=1 --`;
    const post = await t.api('post', '/community/posts', user.token).send({ body }).expect(201);
    expect(post.body.body).toBe(body);
    const search = await t.api('get', `/teams?search=${encodeURIComponent("' OR '1'='1")}`);
    expect(search.body).toEqual([]);
    expect((await t.api('get', '/users/me', user.token)).status).toBe(200);
  });

  it('sends an announcement only to the chosen audience', async () => {
    const [admin, manager, player] = await Promise.all([t.admin(), t.manager(), t.register()]);
    const title = unique('Managers only');
    const sent = await t.api('post', '/notifications/admin/broadcast', admin.token).send({ title, body: 'Meeting', audience: 'MANAGERS' }).expect(201);
    const titles = async (token: string) => (await t.api('get', '/notifications', token)).body.map((n: any) => n.title);
    expect(sent.body.sentCount).toBeGreaterThan(0);
    expect(await titles(manager.token)).toContain(title);
    expect(await titles(player.token)).not.toContain(title);
  });

  it('returns notification text and read state in the fields the app reads', async () => {
    const [user, admin] = await Promise.all([t.register(), t.admin()]);
    const title = unique('Maintenance');
    await t.api('post', '/notifications/admin/broadcast', admin.token).send({ title, body: 'Tonight at 10', audience: 'ALL' }).expect(201);
    const mine = async () => (await t.api('get', '/notifications', user.token)).body.find((n: any) => n.title === title);
    expect(await mine()).toMatchObject({ title, body: 'Tonight at 10', readAt: null, isRead: false });
    await t.api('patch', `/notifications/${(await mine()).id}/read`, user.token).expect(200);
    expect((await mine()).readAt).toBeTruthy();
  });

  it('takes an organizer application from submission to an approved workspace', async () => {
    const [user, admin] = await Promise.all([t.register(), t.admin()]);
    const app = await t.api('post', '/role-applications', user.token)
      .send({ requestedRole: 'organizer', organization: 'Galle Sports', experience: 'Five years running local cups' }).expect(201);
    const mine = await t.api('get', '/role-applications/mine', user.token);
    expect(mine.body[0]).toMatchObject({ organization: 'Galle Sports', experience: 'Five years running local cups', status: 'PENDING' });
    const review = () => t.api('patch', `/role-applications/${app.body.id}/review`, admin.token).send({ status: 'approved' });
    expect((await review()).status).toBe(200);
    expect((await review()).status).toBe(409);
    const me = await t.api('patch', '/users/me', user.token).send({ activeWorkspace: 'TOURNAMENT_ORGANIZER' });
    expect(me.body.roles).toContain('organizer');
  });

  it('files and resolves a moderation report', async () => {
    const [user, admin] = await Promise.all([t.register(), t.admin()]);
    const report = await t.api('post', '/reports', user.token).send({ targetType: 'post', targetId: 'abc', reason: 'Spam content' }).expect(201);
    const res = await t.api('patch', `/reports/${report.body.id}`, admin.token).send({ status: 'resolved', moderatorNote: 'Removed' });
    expect(res.body).toMatchObject({ status: 'resolved', moderatorId: admin.id });
  });

  it('counts today in the dashboard activity', async () => {
    const admin = await t.admin();
    await t.register();
    const { body } = await t.api('get', '/statistics/overview', admin.token);
    expect(body.dailyActivity).toHaveLength(7);
    expect(body.dailyActivity.at(-1).players).toBeGreaterThan(0);
    expect(body.needsAttention).toBeDefined();
    expect((await t.api('get', '/statistics/overview')).body.needsAttention).toBeUndefined();
  });

  it('allows configured origins only, over HTTP and WebSocket', async () => {
    const origin = async (value: string) => (await t.api('get', '/health').set('Origin', value)).headers['access-control-allow-origin'];
    expect(await origin('https://admin.example.com')).toBe('https://admin.example.com');
    expect(await origin('https://sportlk-admin-git-main.vercel.app')).toBe('https://sportlk-admin-git-main.vercel.app');
    expect(await origin('https://evil.example')).toBeUndefined();
    expect(await origin('https://sportlk-admin-x.evil.vercel.app')).toBeUndefined();
    const attempt = (value?: string) => new Promise<string>((resolve) => {
      const s = io(t.url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: value ? { origin: value } : {} });
      s.on('connect', () => { s.disconnect(); resolve('connected'); });
      s.on('connect_error', () => { s.disconnect(); resolve('refused'); });
    });
    expect(await attempt('https://admin.example.com')).toBe('connected');
    expect(await attempt(undefined)).toBe('connected'); // the native app sends no Origin
    expect(await attempt('https://evil.example')).toBe('refused');
  });

  it('sends security headers and reports database readiness', async () => {
    const live = await t.api('get', '/health');
    const short = await request(t.url).get('/health').expect(200);
    expect(short.body).toEqual({ ...live.body, timestamp: expect.any(String) });
    expect(live.body.status).toBe('UP');
    expect(live.headers['x-content-type-options']).toBe('nosniff');
    expect(live.headers['x-powered-by']).toBeUndefined();
    expect((await t.api('get', '/health/ready')).body).toMatchObject({ status: 'UP', database: 'UP' });
  });

  it('maps database constraint errors to client errors', async () => {
    const manager = await t.manager();
    const res = await t.api('post', '/teams', manager.token)
      .send({ managerId: manager.id, teamName: unique('Big'), sportType: 'FUTSAL', logoUrl: `https://x.example/${'a'.repeat(70000)}` });
    expect(res.status).toBe(400);
    expect(res.text).not.toMatch(/ER_|INSERT INTO/);
  });
});

import { TestApp, unique } from './support/app';

describe('authentication and accounts', () => {
  let t: TestApp;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());

  it('registers every new account as a player, whatever role is requested', async () => {
    const res = await t.api('post', '/auth/register').send({
      email: `${unique('role')}@example.com`, password: 'Password-123', displayName: 'Wants Admin', role: 'admin',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.roles).toEqual(['player']);
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('logs in case-insensitively, rejects bad credentials and invalid input', async () => {
    const user = await t.register();
    expect((await t.api('post', '/auth/login').send({ email: user.email.toUpperCase(), password: user.password })).status).toBe(201);
    expect((await t.api('post', '/auth/login').send({ email: user.email, password: 'wrong-password' })).status).toBe(401);
    expect((await t.api('post', '/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' })).status).toBe(401);
    expect((await t.api('post', '/auth/register').send({ email: 'bad', password: 'short', displayName: 'x' })).status).toBe(400);
  });

  it('answers 409, never 500, for duplicate registrations including simultaneous ones', async () => {
    const body = { email: `${unique('dup')}@example.com`, password: 'Password-123', displayName: 'Twin' };
    const results = await Promise.all([1, 2, 3].map(() => t.api('post', '/auth/register').send(body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('rotates refresh tokens and rejects a used one, an access token and a logged-out one', async () => {
    const user = await t.register();
    const first = await t.api('post', '/auth/refresh').send({ refreshToken: user.refreshToken });
    expect(first.status).toBe(201);
    expect(first.body.refreshToken).not.toBe(user.refreshToken);
    expect((await t.api('post', '/auth/refresh').send({ refreshToken: user.refreshToken })).status).toBe(401);
    expect((await t.api('post', '/auth/refresh').send({ refreshToken: first.body.accessToken })).status).toBe(401);
    await t.api('post', '/auth/logout', first.body.accessToken).expect(201);
    expect((await t.api('post', '/auth/refresh').send({ refreshToken: first.body.refreshToken })).status).toBe(401);
  });

  it('requires a valid access token and refuses a refresh token in its place', async () => {
    const user = await t.register();
    expect((await t.api('get', '/users/me')).status).toBe(401);
    expect((await t.api('get', '/users/me', 'garbage')).status).toBe(401);
    expect((await t.api('get', '/users/me', user.refreshToken)).status).toBe(401);
    expect((await t.api('get', '/users/me', user.token)).body.email).toBe(user.email);
  });

  it('lets a player edit the profile but not enter an unapproved workspace', async () => {
    const user = await t.register();
    const ok = await t.api('patch', '/users/me', user.token).send({ displayName: 'New Name', city: 'Kandy', sports: ['Cricket'] });
    expect(ok.body).toMatchObject({ displayName: 'New Name', city: 'Kandy', sports: ['Cricket'] });
    expect((await t.api('patch', '/users/me', user.token).send({ activeWorkspace: 'TOURNAMENT_ORGANIZER' })).status).toBe(403);
    expect((await t.api('patch', '/users/me', user.token).send({ baseRole: 'ADMIN' })).status).toBe(400);
  });

  it('suspends a user immediately and blocks the token, refresh and login', async () => {
    const admin = await t.admin();
    const user = await t.register();
    expect((await t.api('patch', `/users/${user.id}/status`, user.token).send({ status: 'suspended' })).status).toBe(403);
    await t.api('patch', `/users/${user.id}/status`, admin.token).send({ status: 'suspended' }).expect(200);
    expect((await t.api('get', '/users/me', user.token)).status).toBe(401);
    expect((await t.api('post', '/auth/refresh').send({ refreshToken: user.refreshToken })).status).toBe(401);
    expect((await t.api('post', '/auth/login').send({ email: user.email, password: user.password })).status).toBe(401);
  });

  it('does not let an admin suspend their own or another admin account', async () => {
    const admin = await t.admin();
    const other = await t.register('Second Admin');
    await t.db.query("UPDATE users SET base_role = 'ADMIN' WHERE id = ?", [other.id]);
    const results = [
      await t.api('patch', `/users/${other.id}/status`, admin.token).send({ status: 'suspended' }),
      await t.api('patch', `/users/${other.id}/status`, other.token).send({ status: 'disabled' }),
    ];
    expect(results.map((r) => r.status)).toEqual([403, 403]);
  });

  it('limits repeated password guesses against one account', async () => {
    const user = await t.register();
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) {
      statuses.push((await t.api('post', '/auth/login').send({ email: user.email, password: `guess-${i}` })).status);
    }
    expect(statuses).toContain(429);
    const someoneElse = await t.register();
    expect((await t.api('post', '/auth/login').send({ email: someoneElse.email, password: someoneElse.password })).status).toBe(201);
  });
});

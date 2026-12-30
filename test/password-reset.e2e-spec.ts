import { JwtService } from '@nestjs/jwt';
import { Account, TestApp } from './support/app';

describe('password reset and token lifetime', () => {
  let t: TestApp;
  let mail: jest.SpyInstance;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());
  beforeEach(() => {
    mail = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('{}', { status: 201 }));
  });
  afterEach(() => mail.mockRestore());

  const forgot = (email: string) => t.api('post', '/auth/forgot-password').send({ email });
  const reset = (token: string, password: string) => t.api('post', '/auth/reset-password').send({ token, password });
  const login = (account: Account, password: string) => t.api('post', '/auth/login').send({ email: account.email, password });
  const until = async (ready: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await ready()); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await ready()).toBe(true);
  };
  const stored = async (account: Account) => t.db.query('SELECT token_hash, used_at FROM password_reset_tokens WHERE user_email = ?', [account.email]);
  const requestToken = async (account: Account) => {
    const before = mail.mock.calls.length;
    expect((await forgot(account.email)).status).toBe(201);
    await until(() => mail.mock.calls.length > before);
    const body = JSON.parse(mail.mock.calls[before][1].body);
    expect(body.to).toEqual([{ email: account.email }]);
    return new URL(body.textContent.match(/https?:\S+/)[0]).searchParams.get('token')!;
  };

  it('changes the password once, ends the session and stores only a hash of the token', async () => {
    const user = await t.register();
    const token = await requestToken(user);
    expect((await stored(user))[0].token_hash).not.toContain(token);
    const results = await Promise.all([reset(token, 'New-Password-1'), reset(token, 'New-Password-1')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await reset(token, 'New-Password-2')).status).toBe(400);
    expect((await login(user, user.password)).status).toBe(401);
    expect((await t.api('post', '/auth/refresh').send({ refreshToken: user.refreshToken })).status).toBe(401);
    expect((await login(user, 'New-Password-1')).status).toBe(201);
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const user = await t.register();
    const [known, unknown] = [await forgot(user.email), await forgot('nobody-here@example.com')];
    expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
    await until(() => mail.mock.calls.length === 1);
    expect(JSON.parse(mail.mock.calls[0][1].body).to).toEqual([{ email: user.email }]);
  });

  it('refuses expired, replaced and invented links', async () => {
    const user = await t.register();
    const replaced = await requestToken(user);
    const expired = await requestToken(user);
    await t.db.query('UPDATE password_reset_tokens SET expires_at = expires_at - INTERVAL 31 MINUTE WHERE user_email = ?', [user.email]);
    for (const token of [replaced, expired, 'invented']) expect((await reset(token, 'New-Password-1')).status).toBe(400);
    expect((await login(user, user.password)).status).toBe(201);
  });

  it('keeps no usable token when the email cannot be sent', async () => {
    const user = await t.register();
    mail.mockImplementation(async () => new Response('{"message":"down"}', { status: 500 }));
    expect((await forgot(user.email)).status).toBe(201);
    await until(async () => mail.mock.calls.length === 1 && (await stored(user)).length === 0);
  });

  it('says so, for every address, when email is not set up', async () => {
    const from = process.env.EMAIL_FROM;
    process.env.EMAIL_FROM = '';
    const user = await t.register();
    const statuses = [(await forgot(user.email)).status, (await forgot('nobody-here@example.com')).status];
    process.env.EMAIL_FROM = from;
    expect(statuses).toEqual([503, 503]);
  });

  it('holds an admin to the longer password', async () => {
    const admin = await t.register('Admin To Be');
    await t.db.query("UPDATE users SET base_role = 'ADMIN' WHERE id = ?", [admin.id]);
    const token = await requestToken(admin);
    expect((await reset(token, 'Short-Pw-1')).status).toBe(400);
    expect((await reset(token, 'Long-Enough-Password-1')).status).toBe(201);
  });

  it('refuses expired access tokens and tokens signed with another secret', async () => {
    const admin = await t.admin();
    const claims = { sub: admin.id, email: admin.email, roles: ['admin'] };
    const sign = (secret: string, expiresIn: number) => new JwtService({}).sign(claims, { secret, expiresIn });
    const secret = process.env.JWT_ACCESS_SECRET!;
    expect((await t.api('get', '/users', sign(secret, 60))).status).toBe(200);
    expect((await t.api('get', '/users', sign(secret, -1))).status).toBe(401);
    expect((await t.api('get', '/users', sign('x'.repeat(40), 60))).status).toBe(401);
  });
});

import { Account, TestApp } from './support/app';

const RECEIPT = 'data:image/png;base64,iVBORw0KGgo=';

describe('public endpoints and access control', () => {
  let t: TestApp;
  let organizer: Account;
  let manager: Account;
  let otherManager: Account;
  let player: Account;
  let team: { id: string };
  let paid: { id: string };

  beforeAll(async () => {
    t = await TestApp.start();
    [organizer, manager, otherManager, player] = await Promise.all([
      t.organizer('Olivia Organizer'), t.manager('Mina Manager'), t.manager('Other Manager'), t.register('Plain Player'),
    ]);
    await t.db.query("UPDATE users SET phone_number = '+94711111111' WHERE id IN (?, ?)", [organizer.id, manager.id]);
    team = await t.team(manager);
    paid = await t.tournament(organizer, { registrationFee: 5000 });
    await t.api('post', `/tournaments/${paid.id}/register`, manager.token)
      .send({ teamId: team.id, receiptImageUrl: RECEIPT, paymentReference: 'BANK-REF-77' }).expect(201);
  });
  afterAll(() => t.stop());

  it.each([
    ['/tournaments', () => '/tournaments'],
    ['/tournaments/:id', () => `/tournaments/${paid.id}`],
    ['/tournaments/:id/registrations', () => `/tournaments/${paid.id}/registrations`],
    ['/teams', () => '/teams'],
    ['/teams/:id', () => `/teams/${team.id}`],
    ['/teams/:id/members', () => `/teams/${team.id}/members`],
    ['/teams/manager/:id', () => `/teams/manager/${manager.id}`],
    ['/statistics/players/:id', () => `/statistics/players/${manager.id}`],
  ])('%s does not expose contact details or payment receipts to the public', async (_name, path) => {
    const res = await t.api('get', path());
    expect(res.status).toBe(200);
    for (const secret of [organizer.email, manager.email, '+94711111111', 'iVBORw0KGgo', 'BANK-REF-77']) {
      expect(res.text).not.toContain(secret);
    }
  });

  it('still shows public names so the apps can render them', async () => {
    const detail = await t.api('get', `/tournaments/${paid.id}`);
    expect(detail.body.organizer).toMatchObject({ id: organizer.id, displayName: 'Olivia Organizer' });
    const publicTeam = await t.api('get', `/teams/${team.id}`);
    expect(publicTeam.body.manager.displayName).toBe('Mina Manager');
    expect(publicTeam.body.playersCount).toBe(1);
  });

  it('shows receipts to the organizer, an admin and the paying manager only', async () => {
    const admin = await t.admin();
    const path = `/tournaments/${paid.id}/registrations`;
    for (const viewer of [organizer, admin, manager]) {
      const res = await t.api('get', path, viewer.token);
      expect(res.body[0]).toMatchObject({ receiptImageUrl: RECEIPT, paymentReference: 'BANK-REF-77' });
    }
    for (const viewer of [player, otherManager]) {
      expect((await t.api('get', path, viewer.token)).text).not.toContain('iVBORw0KGgo');
    }
  });

  it('shows squad contact details to the team manager', async () => {
    const res = await t.api('get', `/teams/${team.id}/members`, manager.token);
    expect(res.body[0].user.email).toBe(manager.email);
  });

  it('keeps the demo seeders away from the public and from normal users', async () => {
    expect((await t.api('post', '/tournaments/seed-demo')).status).toBe(401);
    expect((await t.api('post', '/tournaments/seed-demo', organizer.token)).status).toBe(403);
    expect((await t.api('post', '/teams/seed', manager.token)).status).toBe(403);
  });

  it.each([
    ['get', '/users'], ['get', '/reports'], ['get', '/role-applications'], ['get', '/notifications/admin/all'],
    ['get', '/admin/teams'], ['get', '/admin/teams/reports'], ['get', '/admin/tournaments'], ['get', '/admin/tournaments/reports'],
    ['post', '/notifications/admin/broadcast'], ['post', '/venues'], ['patch', '/venues/1'], ['delete', '/venues/1'],
    ['delete', '/admin/tournaments/1'], ['post', '/admin/teams/1/suspend'],
  ] as const)('%s %s is admin-only', async (method, path) => {
    expect((await t.api(method, path)).status).toBe(401);
    expect((await t.api(method, path, organizer.token)).status).toBe(403);
    expect((await t.api(method, path, manager.token)).status).toBe(403);
  });

  it('checks ownership, not just role', async () => {
    expect((await t.api('patch', `/teams/${team.id}`, otherManager.token).send({ teamBio: 'mine now' })).status).toBe(403);
    const intruder = await t.organizer();
    expect((await t.api('patch', `/tournaments/${paid.id}`, intruder.token).send({ city: 'X' })).status).toBe(403);
    expect((await t.api('delete', `/tournaments/${paid.id}`, intruder.token)).status).toBe(403);
    expect((await t.api('post', `/tournaments/${paid.id}/generate-bracket`, intruder.token).send({})).status).toBe(403);
  });
});

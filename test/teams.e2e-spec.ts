import { TestApp, unique } from './support/app';

describe('teams and squads', () => {
  let t: TestApp;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());

  it('runs the invitation flow end to end and records it in the database', async () => {
    const [manager, player] = await Promise.all([t.manager(), t.register()]);
    const team = await t.team(manager);
    const invite = await t.api('post', `/teams/${team.id}/invitations`, manager.token).send({ email: player.email });
    expect(invite.status).toBe(201);
    expect((await t.api('post', `/teams/${team.id}/invitations`, manager.token).send({ email: player.email })).status).toBe(409);
    const mine = await t.api('get', '/teams/invitations/mine', player.token);
    expect(mine.body).toHaveLength(1);
    expect(mine.text).not.toContain(manager.email);
    await t.api('post', `/teams/invitations/${invite.body.id}/accept`, player.token).expect(200);
    const rows = await t.db.query('SELECT user_id, member_role FROM team_members WHERE team_id = ? ORDER BY id', [team.id]);
    expect(rows.map((r: any) => [String(r.user_id), r.member_role])).toEqual([[manager.id, 'CAPTAIN'], [player.id, 'SQUAD_PLAYER']]);
    const cancel = await t.api('delete', `/teams/${team.id}/invitations/${invite.body.id}`, manager.token);
    expect(cancel.status).toBe(400); // an accepted invitation is history, not something to cancel
  });

  it('runs the join-request flow and tells the manager', async () => {
    const [manager, player] = await Promise.all([t.manager(), t.register('Joining Player')]);
    const team = await t.team(manager);
    const request = await t.api('post', `/teams/${team.id}/join-requests`, player.token).expect(201);
    const inbox = await t.api('get', '/notifications', manager.token);
    expect(inbox.body.some((n: any) => /join/i.test(n.title ?? '') && n.body.includes('Joining Player'))).toBe(true);
    await t.api('post', `/teams/${team.id}/join-requests/${request.body.id}/accept`, manager.token).expect(200);
    expect((await t.api('post', `/teams/${team.id}/join-requests/${request.body.id}/reject`, manager.token)).status).toBe(400);
    const [row] = await t.db.query('SELECT status FROM team_invitations WHERE id = ?', [request.body.id]);
    expect(row.status).toBe('ACCEPTED');
  });

  it('closes a join request when the player already joined through an invitation', async () => {
    const [manager, player] = await Promise.all([t.manager(), t.register()]);
    const team = await t.team(manager);
    const request = await t.api('post', `/teams/${team.id}/join-requests`, player.token).expect(201);
    await t.api('post', `/teams/${team.id}/members`, manager.token).send({ userId: player.id }).expect(201);
    await t.api('post', `/teams/${team.id}/join-requests/${request.body.id}/accept`, manager.token).expect(200);
    const pending = await t.api('get', `/teams/${team.id}/join-requests`, manager.token);
    expect(pending.body).toEqual([]);
  });

  it('does not let a manager lift an admin suspension', async () => {
    const [manager, admin] = await Promise.all([t.manager(), t.admin()]);
    const team = await t.team(manager);
    const suspended = await t.api('post', `/admin/teams/${team.id}/suspend`, admin.token).send({ reason: 'Fake roster' });
    expect(suspended.body.suspensionDetails).toMatchObject({ reason: 'Fake roster', suspendedBy: 'Test Admin' });
    const lift = await t.api('patch', `/teams/${team.id}`, manager.token).send({ status: 'ACTIVE' });
    expect(lift.status).toBe(403);
    const [row] = await t.db.query('SELECT status FROM teams WHERE id = ?', [team.id]);
    expect(row.status).toBe('SUSPENDED');
    await t.api('post', `/admin/teams/${team.id}/reactivate`, admin.token).expect(200);
  });

  it('does not let a manager mark a team as suspended, but allows deactivating it', async () => {
    const manager = await t.manager();
    const team = await t.team(manager);
    expect((await t.api('patch', `/teams/${team.id}`, manager.token).send({ status: 'SUSPENDED' })).status).toBe(400);
    expect((await t.api('patch', `/teams/${team.id}`, manager.token).send({ status: 'INACTIVE' })).body.status).toBe('INACTIVE');
  });

  it('never invents contact details in the admin view', async () => {
    const [manager, admin] = await Promise.all([t.manager(), t.admin()]);
    const team = await t.team(manager);
    const detail = await t.api('get', `/admin/teams/${team.id}`, admin.token);
    expect(detail.body.manager.email).toBe(manager.email);
    expect(detail.text).not.toMatch(/\+94 77 (000 0000|123 4567)/);
  });

  it('lists a manager\'s new team at once, with its logo and description', async () => {
    const manager = await t.manager();
    const logoUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const team = await t.api('post', '/teams', manager.token).send({
      managerId: manager.id, teamName: unique('Instant'), sportType: 'CRICKET', teamBio: 'Weekend side', logoUrl,
    });
    expect(team.status).toBe(201);
    const listed = (await t.api('get', `/teams?search=${team.body.teamName}`)).body;
    expect(listed).toEqual([expect.objectContaining({ id: team.body.id, status: 'ACTIVE', teamBio: 'Weekend side', logoUrl })]);
  });

  it('lets only team managers create teams, and only for themselves', async () => {
    const [manager, organizer, player, admin] = await Promise.all([t.manager(), t.organizer(), t.register(), t.admin()]);
    const body = { managerId: manager.id, teamName: unique('Nobody'), sportType: 'FUTSAL' };
    expect((await t.api('post', '/teams')).status).toBe(401);
    for (const other of [organizer, player, admin]) {
      expect((await t.api('post', '/teams', other.token).send({ ...body, managerId: other.id })).status).toBe(403);
    }
    expect((await t.api('post', '/admin/teams', admin.token).send(body)).status).toBe(404);
    expect((await t.api('post', '/teams', (await t.manager()).token).send(body)).status).toBe(403);
    expect((await t.api('get', `/teams?search=${body.teamName}`)).body).toEqual([]);
  });

  it('refuses a logo that would not fit in the database', async () => {
    const manager = await t.manager();
    const team = await t.team(manager);
    const res = await t.api('patch', `/teams/${team.id}`, manager.token).send({ logoUrl: `data:image/png;base64,${'A'.repeat(70000)}` });
    expect(res.status).toBe(400);
    expect(res.text).toContain('too large');
  });

  it('lets an admin delete a team, with its unplayed fixtures and entries, and tells the people affected', async () => {
    const [manager, organizer, admin] = await Promise.all([t.manager(), t.organizer(), t.admin()]);
    const { id, teamIds } = await t.filledTournament(organizer, manager, 2);
    const [gone, opponent] = teamIds;
    await t.db.query("INSERT INTO matches (home_team_id, away_team_id, scheduled_start_time) VALUES (?, ?, '2030-01-01')", [opponent, gone]);

    for (const other of [manager, organizer]) {
      expect((await t.api('delete', `/admin/teams/${gone}`, other.token)).status).toBe(403);
    }
    await t.api('delete', `/admin/teams/${gone}`, admin.token).expect(200);

    expect((await t.api('get', `/teams/${gone}`)).status).toBe(404);
    expect((await t.api('get', `/teams/${opponent}`)).status).toBe(200);
    for (const table of ['team_members', 'tournament_registrations']) {
      expect(await t.db.query(`SELECT id FROM ${table} WHERE team_id = ?`, [gone])).toEqual([]);
    }
    expect(await t.db.query('SELECT id FROM matches WHERE ? IN (home_team_id, away_team_id)', [gone])).toEqual([]);
    expect((await t.api('get', `/tournaments/${id}/registrations`)).body).toHaveLength(1);
    const titles = await t.db.query('SELECT notification_title t FROM notifications WHERE recipient_id IN (?, ?)', [manager.id, organizer.id]);
    expect(titles.map((row: any) => row.t)).toEqual(expect.arrayContaining(['Team removed', 'Team removed from your tournament']));
    expect((await t.api('delete', `/admin/teams/${gone}`, admin.token)).status).toBe(404);
  });

  it('keeps a team that has results or is in a running tournament', async () => {
    const [manager, organizer, admin] = await Promise.all([t.manager(), t.organizer(), t.admin()]);
    const { id, teamIds } = await t.filledTournament(organizer, manager, 2);
    await t.api('patch', `/tournaments/${id}`, organizer.token).send({ tournamentStatus: 'ONGOING' }).expect(200);
    const running = await t.api('delete', `/admin/teams/${teamIds[0]}`, admin.token);
    expect([running.status, running.body.message]).toEqual([409, expect.stringContaining('Suspend the team instead')]);

    const [a, b] = [await t.team(manager), await t.team(manager)];
    await t.db.query(
      "INSERT INTO matches (home_team_id, away_team_id, scheduled_start_time, match_status, winner_team_id) VALUES (?, ?, '2026-01-01', 'COMPLETED', ?)",
      [a.id, b.id, a.id]);
    for (const team of [a, b]) expect((await t.api('delete', `/admin/teams/${team.id}`, admin.token)).status).toBe(409);
    expect((await t.rounds(id))[0].matches[0].match).toBeTruthy();
  });

  it('gives simultaneous team reports different numbers', async () => {
    const [manager, reporter] = await Promise.all([t.manager(), t.register()]);
    const team = await t.team(manager);
    const results = await Promise.all([1, 2, 3, 4].map(() => t.api('post', `/teams/${team.id}/reports`, reporter.token)
      .send({ reason: 'OTHER', details: 'Something went wrong here' })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.reportNumber)).size).toBe(4);
  });

  it('answers 409 when two managers claim one team name at once, leaving one complete team', async () => {
    const [a, b] = await Promise.all([t.manager(), t.manager()]);
    const teamName = unique('Same');
    const create = (m: typeof a) => t.api('post', '/teams', m.token).send({ managerId: m.id, teamName, sportType: 'FUTSAL' });
    const results = await Promise.all([create(a), create(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const [row] = await t.db.query(
      'SELECT COUNT(DISTINCT t.id) teams, COUNT(m.id) members FROM teams t LEFT JOIN team_members m ON m.team_id = t.id WHERE t.team_name = ?', [teamName]);
    expect([Number(row.teams), Number(row.members)]).toEqual([1, 1]);
  });
});

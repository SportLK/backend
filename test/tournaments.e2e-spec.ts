import { Account, TestApp } from './support/app';

describe('tournaments and brackets', () => {
  let t: TestApp;
  let organizer: Account;
  let manager: Account;
  beforeAll(async () => {
    t = await TestApp.start();
    [organizer, manager] = await Promise.all([t.organizer(), t.manager()]);
  });
  afterAll(() => t.stop());

  const generate = (id: string, body = {}) => t.api('post', `/tournaments/${id}/generate-bracket`, organizer.token).send(body);
  const crown = (id: string, bracketId: string, winnerTeamId: string) =>
    t.api('patch', `/tournaments/${id}/bracket/${bracketId}/winner`, organizer.token).send({ winnerTeamId });

  /** Plays every ready fixture (team1 always wins) until nothing is left to play. */
  async function playOut(id: string) {
    let played = 0;
    for (let guard = 0; guard < 80; guard += 1) {
      const nodes = (await t.rounds(id)).flatMap((r) => r.matches);
      const next = nodes.find((n: any) => n.team1 && n.team2 && !n.winner);
      if (!next) return { played, nodes };
      const res = await crown(id, next.bracketId, next.team1.id);
      if (res.status !== 200) throw new Error(`advance failed ${res.status} ${res.text}`);
      played += 1;
    }
    throw new Error('bracket never finished');
  }

  it.each([
    [{ minParticipatingTeams: 10, maxParticipatingTeams: 4 }],
    [{ startDate: '2030-02-10', endDate: '2030-02-01' }],
    [{ startDate: 'not-a-date' }],
    [{ startDate: '2030-02-31' }],
    [{ registrationDeadline: '2031-01-01' }],
    [{ maxParticipatingTeams: 1 }],
    [{ tournamentFormat: 'GROUP_AND_KNOCKOUT', maxParticipatingTeams: 4 }],
    [{ registrationFee: -1 }],
    [{ startTime: '25:00' }],
    [{ startTime: '9am' }],
  ])('rejects the invalid configuration %j', async (overrides) => {
    const res = await t.api('post', '/tournaments', organizer.token).send({
      tournamentName: 'Broken Cup', sportType: 'FUTSAL', startDate: '2030-01-10', endDate: '2030-01-20', ...overrides,
    });
    expect(res.status).toBe(400);
  });

  it('publishes an organizer\'s tournament at once, with every detail', async () => {
    const details = { description: 'Night league', city: 'Galle', startTime: '18:30', bannerImageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' };
    const { id } = await t.tournament(organizer, details);
    const listed = (await t.api('get', `/tournaments?organizerId=${organizer.id}&search=Galle`)).body;
    expect(listed).toEqual([expect.objectContaining({ id, tournamentStatus: 'OPEN_FOR_REGISTRATION', ...details })]);
    const entry = await t.api('post', `/tournaments/${id}/register`, manager.token).send({ teamId: (await t.team(manager)).id });
    expect([entry.status, entry.body.registrationStatus]).toEqual([201, 'CONFIRMED']);

    const edited = await t.api('patch', `/tournaments/${id}`, organizer.token).send({ tournamentName: 'Renamed Cup', startTime: null });
    expect(edited.body).toMatchObject({ tournamentName: 'Renamed Cup', startTime: null, description: 'Night league' });
    await t.api('delete', `/tournaments/${id}`, organizer.token).expect(200);
    expect((await t.api('get', `/tournaments/${id}`)).status).toBe(404);
  });

  it('lets only organizers create tournaments, while an admin can delete any', async () => {
    const [player, admin] = await Promise.all([t.register(), t.admin()]);
    const body = { tournamentName: 'Not Yours', sportType: 'FUTSAL', startDate: '2030-01-10', endDate: '2030-01-20' };
    expect((await t.api('post', '/tournaments').send(body)).status).toBe(401);
    for (const other of [manager, player, admin]) {
      expect((await t.api('post', '/tournaments', other.token).send(body)).status).toBe(403);
    }
    expect((await t.api('post', '/admin/tournaments', admin.token).send(body)).status).toBe(404);

    const { id } = await t.tournament(organizer);
    expect((await t.api('patch', `/tournaments/${id}`, admin.token).send({ tournamentName: 'Admin edit' })).status).toBe(403);
    const find = async (path: string, token?: string) =>
      (await t.api('get', path, token)).body.find((item: any) => item.id === id);
    expect((await find('/admin/tournaments', admin.token)).organizer.email).toBe(organizer.email);
    expect((await find('/tournaments')).organizer.email).toBeUndefined();
    await t.api('delete', `/admin/tournaments/${id}`, admin.token).expect(200);
    expect((await t.api('get', `/tournaments/${id}`)).status).toBe(404);
  });

  it('starts the first fixture at the start time, in Sri Lanka time', async () => {
    const { id } = await t.filledTournament(organizer, manager, 2, { startTime: '18:30' });
    await generate(id).expect(201);
    const [match] = (await t.api('get', `/tournaments/${id}/schedules`)).body;
    expect(match.scheduledStartTime).toBe('2030-01-10T13:00:00.000Z');
  });

  it('finds tournaments by city as well as by name', async () => {
    const { id } = await t.tournament(organizer, { city: 'Trincomalee' });
    const found = await t.api('get', '/tournaments?search=trincomalee');
    expect(found.body.map((item: any) => item.id)).toContain(id);
    expect((await t.api('get', '/tournaments?search=nowhere-at-all')).body).toEqual([]);
  });

  it('refuses to generate with too few confirmed teams', async () => {
    const { id } = await t.filledTournament(organizer, manager, 2, { minParticipatingTeams: 4 });
    expect((await generate(id)).status).toBe(400);
    expect(await t.status(id)).toBe('OPEN_FOR_REGISTRATION');
  });

  it.each([2, 3, 4, 5, 6, 7, 9])('plays a knockout with %i teams through to one champion', async (count) => {
    const { id, teamIds } = await t.filledTournament(organizer, manager, count);
    expect((await generate(id)).status).toBe(201);
    const first = (await t.rounds(id))[0].matches;
    expect(first.every((n: any) => n.team1 || n.team2)).toBe(true);
    const seeded = first.flatMap((n: any) => [n.team1?.id, n.team2?.id]).filter(Boolean).map(String);
    expect(seeded.sort()).toEqual([...teamIds].sort());
    const { played, nodes } = await playOut(id);
    expect(played).toBe(count - 1);
    expect(nodes.every((n: any) => n.winner)).toBe(true);
    expect(await t.status(id)).toBe('COMPLETED');
  });

  it('keeps a round robin running until its last fixture, playing every pair once', async () => {
    const { id, teamIds } = await t.filledTournament(organizer, manager, 4, { tournamentFormat: 'ROUND_ROBIN' });
    await generate(id).expect(201);
    const rounds = await t.rounds(id);
    expect(rounds).toHaveLength(3);
    for (const round of rounds) {
      const ids = round.matches.flatMap((n: any) => [n.team1.id, n.team2.id]);
      expect(new Set(ids).size).toBe(teamIds.length); // nobody plays twice on one matchday
    }
    const nodes = rounds.flatMap((r) => r.matches);
    expect(new Set(nodes.map((n: any) => [n.team1.id, n.team2.id].sort().join('-'))).size).toBe(6);
    await crown(id, nodes[0].bracketId, nodes[0].team1.id).expect(200);
    expect(await t.status(id)).toBe('ONGOING');
    await playOut(id);
    expect(await t.status(id)).toBe('COMPLETED');
  });

  it('runs a group stage before the knockout for GROUP_AND_KNOCKOUT', async () => {
    const { id } = await t.filledTournament(organizer, manager, 7, { tournamentFormat: 'GROUP_AND_KNOCKOUT' });
    await generate(id).expect(201);
    const rounds = await t.rounds(id);
    expect(rounds.some((r) => /group/i.test(r.roundName))).toBe(true);
    expect(rounds.at(-1).roundName).toBe('Final');
    expect(rounds.at(-2).matches.every((n: any) => !n.team1 && !n.team2)).toBe(true);
    const { nodes } = await playOut(id);
    expect(nodes.every((n: any) => n.winner)).toBe(true);
    expect(await t.status(id)).toBe('COMPLETED');
  });

  it('never wipes results by regenerating a bracket that has started or finished', async () => {
    const { id } = await t.filledTournament(organizer, manager, 4);
    await generate(id).expect(201);
    await generate(id).expect(201); // nothing played yet: a reshuffle is fine
    const [node] = (await t.rounds(id))[0].matches;
    await crown(id, node.bracketId, node.team1.id).expect(200);
    expect((await generate(id)).status).toBe(409);
    const [row] = await t.db.query("SELECT COUNT(*) c FROM matches WHERE tournament_id = ? AND match_status = 'COMPLETED'", [id]);
    expect(Number(row.c)).toBe(1);
  });

  it('moves the corrected winner into the next fixture, until that fixture has started', async () => {
    const { id } = await t.filledTournament(organizer, manager, 4);
    await generate(id).expect(201);
    const [a, b] = (await t.rounds(id))[0].matches;
    await crown(id, a.bracketId, a.team1.id).expect(200);
    await crown(id, b.bracketId, b.team1.id).expect(200);
    await crown(id, a.bracketId, a.team2.id).expect(200);
    const final = (await t.rounds(id))[1].matches[0];
    expect([final.team1.id, final.team2.id]).toEqual([a.team2.id, b.team1.id]);
    expect([final.match.homeTeamId, final.match.awayTeamId].map(String)).toEqual([a.team2.id, b.team1.id].map(String));
    await t.api('patch', `/matches/${final.match.id}/status`, organizer.token).send({ matchStatus: 'LIVE' }).expect(200);
    expect((await crown(id, a.bracketId, a.team1.id)).status).toBe(409);
  });

  it('starts from the status change, generating fixtures and naming the tournament in the notice', async () => {
    const { id } = await t.filledTournament(organizer, manager, 3);
    await t.api('patch', `/tournaments/${id}`, organizer.token).send({ tournamentStatus: 'ONGOING' }).expect(200);
    expect((await t.rounds(id)).length).toBe(2);
    const inbox = await t.api('get', '/notifications', manager.token);
    const started = inbox.body.find((n: any) => /started/i.test(n.title ?? ''));
    expect(started).toBeDefined();
    expect(started.body).not.toContain('undefined');
  });

  it('does not let the organizer undo an admin suspension or reopen a finished event', async () => {
    const admin = await t.admin();
    const { id } = await t.filledTournament(organizer, manager, 2);
    await t.api('patch', `/admin/tournaments/${id}/suspend`, admin.token).expect(200);
    const res = await t.api('patch', `/tournaments/${id}`, organizer.token).send({ tournamentStatus: 'ONGOING' });
    expect(res.status).toBe(400);
    expect(await t.status(id)).toBe('CANCELLED');
    expect((await generate(id)).status).toBe(400);
  });

  it('enforces capacity, deadline, sport, ownership and team standing on registration', async () => {
    const admin = await t.admin();
    const team = await t.team(manager);
    const register = (id: string, teamId = team.id, token = manager.token) =>
      t.api('post', `/tournaments/${id}/register`, token).send({ teamId });

    const closed = await t.tournament(organizer);
    await t.db.query("UPDATE tournaments SET registration_deadline = '2020-01-01' WHERE id = ?", [closed.id]);
    expect((await register(closed.id)).status).toBe(400);

    const cricket = await t.tournament(organizer, { sportType: 'CRICKET' });
    expect((await register(cricket.id)).status).toBe(400);

    const open = await t.tournament(organizer);
    expect((await register(open.id, team.id, (await t.manager()).token)).status).toBe(403);
    await t.api('post', `/admin/teams/${team.id}/suspend`, admin.token).send({ reason: 'Conduct' }).expect(200);
    expect((await register(open.id)).status).toBe(403);
  });

  it('does not confirm more teams than the event can hold', async () => {
    const paid = await t.tournament(organizer, { registrationFee: 100, maxParticipatingTeams: 2 });
    const regs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const team = await t.team(manager);
      const res = await t.api('post', `/tournaments/${paid.id}/register`, manager.token)
        .send({ teamId: team.id, receiptImageUrl: 'data:image/png;base64,AAAA' }).expect(201);
      regs.push(res.body.id);
    }
    const confirm = (reg: string) => t.api('patch', `/tournaments/${paid.id}/registrations/${reg}`, organizer.token).send({ status: 'CONFIRMED' });
    expect((await confirm(regs[0])).status).toBe(200);
    expect((await confirm(regs[1])).status).toBe(200);
    expect((await confirm(regs[2])).status).toBe(400);
  });

  it.each(['file:///data/user/0/receipt.pdf', 'javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4='])(
    'rejects the unusable or unsafe receipt %s', async (receiptImageUrl) => {
      const paid = await t.tournament(organizer, { registrationFee: 100 });
      const team = await t.team(manager);
      const res = await t.api('post', `/tournaments/${paid.id}/register`, manager.token).send({ teamId: team.id, receiptImageUrl });
      expect(res.status).toBe(400);
    });

  it('does not leave unplayed fixtures behind when a tournament is deleted', async () => {
    const { id } = await t.filledTournament(organizer, manager, 4);
    await generate(id).expect(201);
    const before = await t.db.query('SELECT id FROM matches WHERE tournament_id = ?', [id]);
    await t.api('delete', `/tournaments/${id}`, organizer.token).expect(200);
    const left = await t.db.query('SELECT id FROM matches WHERE id IN (?)', [before.map((r: any) => r.id)]);
    expect(left).toEqual([]);
  });
});

describe('simultaneous results', () => {
  let t: TestApp;
  beforeAll(async () => { t = await TestApp.start(); });
  afterAll(() => t.stop());

  it('creates one correct final when both semi-finals end at the same moment', async () => {
    const [organizer, manager] = await Promise.all([t.organizer(), t.manager()]);
    for (let round = 0; round < 3; round += 1) {
      const { id } = await t.filledTournament(organizer, manager, 4);
      await t.api('post', `/tournaments/${id}/generate-bracket`, organizer.token).send({}).expect(201);
      const [a, b] = (await t.rounds(id))[0].matches;
      const finish = (node: any) => t.api('patch', `/matches/${node.match.id}/status`, organizer.token)
        .send({ matchStatus: 'COMPLETED', winnerTeamId: String(node.team1.id) });
      const results = await Promise.all([finish(a), finish(b)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const final = (await t.rounds(id))[1].matches[0];
      expect([final.team1?.id, final.team2?.id]).toEqual([a.team1.id, b.team1.id]);
      expect(final.match).toBeTruthy();
      const [row] = await t.db.query('SELECT COUNT(*) c FROM matches WHERE tournament_id = ?', [id]);
      expect(Number(row.c)).toBe(3);
    }
  });
});

/**
 * Pure bracket, fixture and standings rules. No database access, so every rule can be unit tested.
 */

/** Two groups of three, with the top two of each going through, is the smallest meaningful group stage. */
export const MIN_GROUP_STAGE_TEAMS = 6;
const GROUP_ROUND_PREFIX = 'Group ';

/** Fisher–Yates: every order is equally likely, unlike sorting with a random comparator. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Seed numbers in bracket order, e.g. 8 → 1,8,4,5,2,7,3,6, so the top seeds meet as late as possible. */
export function seedOrder(bracketSize: number): number[] {
  let order = [1];
  while (order.length < bracketSize) {
    const sum = order.length * 2 + 1;
    order = order.flatMap((seed) => [seed, sum - seed]);
  }
  return order;
}

/** First-round pairings. The leading seeds get the byes, and no pairing is ever empty. */
export function knockoutPairings<T>(teams: readonly T[]): Array<[T, T | null]> {
  if (teams.length < 2) throw new Error('A knockout needs at least two teams');
  let size = 2;
  while (size < teams.length) size *= 2;
  const slots = seedOrder(size).map((seed) => teams[seed - 1] ?? null);
  const pairings: Array<[T, T | null]> = [];
  for (let i = 0; i < size; i += 2) {
    const [a, b] = [slots[i], slots[i + 1]];
    pairings.push(a !== null ? [a, b] : [b as T, null]);
  }
  return pairings;
}

export function knockoutRoundNames(totalRounds: number): string[] {
  const fromFinal = ['Final', 'Semi-Final', 'Quarter-Final', 'Round of 16', 'Round of 32', 'Round of 64'];
  return Array.from({ length: totalRounds }, (_, i) => fromFinal[totalRounds - 1 - i] ?? `Round ${i + 1}`);
}

/** Circle method: every pair meets once and no team plays twice in one matchday. */
export function roundRobinRounds<T>(teams: readonly T[]): Array<Array<[T, T]>> {
  if (teams.length < 2) throw new Error('A round robin needs at least two teams');
  const ring: Array<T | null> = teams.length % 2 === 0 ? [...teams] : [...teams, null];
  const rounds: Array<Array<[T, T]>> = [];
  for (let round = 0; round < ring.length - 1; round += 1) {
    const fixtures: Array<[T, T]> = [];
    for (let i = 0; i < ring.length / 2; i += 1) {
      const [a, b] = [ring[i], ring[ring.length - 1 - i]];
      // Alternate the fixed team's side so it is not always at home.
      if (a !== null && b !== null) fixtures.push(i === 0 && round % 2 === 1 ? [b, a] : [a, b]);
    }
    rounds.push(fixtures);
    ring.splice(1, 0, ring.pop() as T | null);
  }
  return rounds;
}

/** Splits the teams into 2, 4, 8 or 16 groups of at least three. */
export function splitIntoGroups<T>(teams: readonly T[]): T[][] {
  if (teams.length < MIN_GROUP_STAGE_TEAMS) {
    throw new Error(`A group stage needs at least ${MIN_GROUP_STAGE_TEAMS} teams`);
  }
  let count = 2;
  while (teams.length >= count * 2 * 3) count *= 2;
  const groups: T[][] = Array.from({ length: count }, () => []);
  teams.forEach((team, i) => {
    const lap = Math.floor(i / count);
    groups[lap % 2 === 0 ? i % count : count - 1 - (i % count)].push(team);
  });
  return groups;
}

export const groupRoundName = (index: number) => `${GROUP_ROUND_PREFIX}${String.fromCharCode(65 + index)}`;
export const isGroupRound = (roundName: string | null | undefined) => Boolean(roundName?.startsWith(GROUP_ROUND_PREFIX));

/** Winner of one group against runner-up of its neighbour; two teams from one group can only meet again in the final. */
export function groupQualifierPairings<T>(ranked: ReadonlyArray<readonly T[]>): Array<[T, T]> {
  const top: Array<[T, T]> = [];
  const bottom: Array<[T, T]> = [];
  for (let i = 0; i < ranked.length; i += 2) {
    const [a, b] = [ranked[i], ranked[i + 1]];
    top.push([a[0], b[1]]);
    bottom.push([b[0], a[1]]);
  }
  return [...top, ...bottom];
}

export interface FixtureResult {
  homeId: string;
  awayId: string;
  /** null means a draw or no result: one point each. */
  winnerId: string | null;
  homeScore: number;
  awayScore: number;
}

/** Score displays are free text ("150/4 (20.0)", "3"), so the leading number is what can be compared. */
export function leadingNumber(display: string | null | undefined): number {
  const match = /\d+(\.\d+)?/.exec(display ?? '');
  return match ? Number(match[0]) : 0;
}

/** Orders teams by points, score difference, scored, then points in the matches between the tied teams. */
export function rankTeams(teamIds: readonly string[], results: readonly FixtureResult[]): string[] {
  const table = (ids: readonly string[], games: readonly FixtureResult[]) => {
    const rows = new Map(ids.map((id) => [id, { points: 0, diff: 0, scored: 0 }]));
    for (const game of games) {
      for (const [id, own, other] of [
        [game.homeId, game.homeScore, game.awayScore],
        [game.awayId, game.awayScore, game.homeScore],
      ] as const) {
        const row = rows.get(id);
        if (!row) continue;
        row.points += game.winnerId === null ? 1 : game.winnerId === id ? 3 : 0;
        row.diff += own - other;
        row.scored += own;
      }
    }
    return rows;
  };
  const rows = table(teamIds, results);
  const key = (id: string) => {
    const row = rows.get(id)!;
    return `${row.points}|${row.diff}|${row.scored}`;
  };
  const headToHead = (id: string) => {
    const tied = teamIds.filter((other) => key(other) === key(id));
    const games = results.filter((game) => tied.includes(game.homeId) && tied.includes(game.awayId));
    return table(tied, games).get(id)!.points;
  };
  const extra = new Map(teamIds.map((id) => [id, headToHead(id)]));
  return [...teamIds].sort((a, b) => {
    const [x, y] = [rows.get(a)!, rows.get(b)!];
    return y.points - x.points || y.diff - x.diff || y.scored - x.scored || extra.get(b)! - extra.get(a)!;
  });
}

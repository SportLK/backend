import {
  groupQualifierPairings, isGroupRound, groupRoundName, knockoutPairings, knockoutRoundNames, leadingNumber,
  rankTeams, roundRobinRounds, seedOrder, shuffle, splitIntoGroups,
} from './bracket-engine';

const teams = (n: number) => Array.from({ length: n }, (_, i) => `T${i + 1}`);

describe('bracket engine', () => {
  it('seeds a bracket so 1 and 2 can only meet in the final', () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it('places every team once, with no empty pairing, for 2 to 64 teams', () => {
    for (let n = 2; n <= 64; n += 1) {
      const pairings = knockoutPairings(teams(n));
      const size = pairings.length * 2;
      expect(Math.log2(size) % 1).toBe(0);
      expect(size).toBeLessThan(Math.max(3, n * 2));
      expect(pairings.every(([a]) => a !== null)).toBe(true);
      const placed = pairings.flat().filter(Boolean);
      expect(new Set(placed).size).toBe(n);
      expect(placed).toHaveLength(n);
      expect(pairings.filter(([, b]) => b === null)).toHaveLength(size - n);
    }
  });

  it('refuses fewer than two teams', () => {
    expect(() => knockoutPairings(['A'])).toThrow();
    expect(() => roundRobinRounds(['A'])).toThrow();
    expect(() => splitIntoGroups(teams(5))).toThrow();
  });

  it('names rounds from the final backwards', () => {
    expect(knockoutRoundNames(1)).toEqual(['Final']);
    expect(knockoutRoundNames(4)).toEqual(['Round of 16', 'Quarter-Final', 'Semi-Final', 'Final']);
  });

  it('plays every pair once with no team twice in a matchday, for 2 to 20 teams', () => {
    for (let n = 2; n <= 20; n += 1) {
      const rounds = roundRobinRounds(teams(n));
      expect(rounds).toHaveLength(n % 2 === 0 ? n - 1 : n);
      for (const round of rounds) expect(new Set(round.flat()).size).toBe(round.length * 2);
      const pairs = rounds.flat().map((pair) => [...pair].sort().join('-'));
      expect(new Set(pairs).size).toBe((n * (n - 1)) / 2);
      expect(pairs).toHaveLength((n * (n - 1)) / 2);
    }
  });

  it('splits 6 to 64 teams into a power-of-two number of balanced groups of at least three', () => {
    for (let n = 6; n <= 64; n += 1) {
      const groups = splitIntoGroups(teams(n));
      const sizes = groups.map((g) => g.length);
      expect(Math.log2(groups.length) % 1).toBe(0);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(3);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      expect(new Set(groups.flat()).size).toBe(n);
    }
  });

  it('keeps two qualifiers of one group in opposite halves', () => {
    const pairings = groupQualifierPairings([['A1', 'A2'], ['B1', 'B2'], ['C1', 'C2'], ['D1', 'D2']]);
    expect(pairings).toEqual([['A1', 'B2'], ['C1', 'D2'], ['B1', 'A2'], ['D1', 'C2']]);
  });

  it('labels group rounds recognisably', () => {
    expect(groupRoundName(2)).toBe('Group C');
    expect(isGroupRound('Group C')).toBe(true);
    expect(isGroupRound('Final')).toBe(false);
  });

  it('reads the leading number of a free-text score', () => {
    expect(['150/4 (20.0)', '3', 'W 2-1', '', null].map(leadingNumber)).toEqual([150, 3, 2, 0, 0]);
  });

  const game = (homeId: string, awayId: string, homeScore: number, awayScore: number) => ({
    homeId, awayId, homeScore, awayScore,
    winnerId: homeScore === awayScore ? null : homeScore > awayScore ? homeId : awayId,
  });

  it('ranks by points, then difference, then scored', () => {
    expect(rankTeams(['A', 'B', 'C'], [game('A', 'B', 1, 0), game('B', 'C', 5, 0), game('A', 'C', 0, 0)])).toEqual(['A', 'B', 'C']);
    expect(rankTeams(['A', 'B', 'C', 'D'], [game('A', 'C', 1, 0), game('B', 'D', 4, 0)]).slice(0, 2)).toEqual(['B', 'A']);
  });

  it('separates level teams by their own match', () => {
    const noScore = (homeId: string, awayId: string, winnerId: string) => ({ homeId, awayId, winnerId, homeScore: 0, awayScore: 0 });
    // A and B both win once and lose once; B beat A.
    const results = [noScore('A', 'C', 'A'), noScore('A', 'B', 'B'), noScore('B', 'D', 'D'), noScore('C', 'D', 'C')];
    const ranked = rankTeams(['A', 'B'], results);
    expect(ranked).toEqual(['B', 'A']);
  });

  it('shuffles without losing or repeating anyone', () => {
    expect(shuffle(teams(30)).sort()).toEqual(teams(30).sort());
    expect(shuffle([1, 2, 3], () => 0)).toEqual([2, 3, 1]);
  });
});

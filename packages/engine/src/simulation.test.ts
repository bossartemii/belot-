import { describe, expect, it } from "vitest";
import {
  createDeal, getPlayerView, reduceDeal, teamOf,
  type AnnouncementType, type DealAction, type DealState, type TeamId
} from "./deal";
import { createMatch, reduceMatch, type MatchState, type MatchTarget } from "./match";
import { cardPoints, legalCards, makeDeck, seededRandom, SUITS, type Seat } from "./index";

const SEATS: readonly Seat[] = [0, 1, 2, 3];

/** Seeded random bot: picks only actions the authoritative reducer should accept. */
function botAction(state: DealState, random: () => number): DealAction {
  const player = state.currentPlayer;
  switch (state.phase) {
    case "BIDDING_ROUND_1":
      return { type: "BID", player, choice: random() < 0.35 ? "TAKE" : "PASS" };
    case "BIDDING_ROUND_2": {
      if (random() < 0.5) return { type: "BID", player, choice: "PASS" };
      const suits = SUITS.filter(suit => suit !== state.upCard?.suit);
      return { type: "BID", player, choice: { suit: suits[Math.floor(random() * suits.length)] } };
    }
    case "TRICK_SETTLED":
      return { type: "ADVANCE_TRICK" };
    case "TRICK_PLAY": {
      if (state.completedTricksCount === 0 && !state.declarationPlayers.includes(player)) {
        const types = state.privateDetectedAnnouncements
          .filter(a => a.player === player && random() < 0.8)
          .map(a => a.type);
        return { type: "DECLARE", player, announcements: types };
      }
      const legal = legalCards(state.hands[player], state.currentTrick, state.trumpSuit!);
      return { type: "PLAY_CARD", player, cardId: legal[Math.floor(random() * legal.length)].id };
    }
    default:
      throw new Error(`No bot action in phase ${state.phase}`);
  }
}

type DealTrace = { actions: DealAction[]; states: DealState[] };

function playMatch(seed: number, dealer: Seat, target: MatchTarget, botSeed = seed) {
  const random = seededRandom(botSeed);
  let match: MatchState = createMatch(seed, dealer, target);
  const actions: DealAction[] = [];
  const history: MatchState[] = [match];
  for (let step = 0; step < 20_000 && match.winner === null; step++) {
    const action = botAction(match.activeDeal, random);
    const next = reduceMatch(match, action);
    if (next === match) throw new Error(`Rejected bot action ${JSON.stringify(action)} at step ${step}`);
    actions.push(action);
    history.push(next);
    match = next;
  }
  return { match, actions, history };
}

function playDeal(initial: DealState, botSeed: number): DealTrace {
  const random = seededRandom(botSeed);
  let state = initial;
  const trace: DealTrace = { actions: [], states: [state] };
  while (state.phase !== "RESOLVED" && state.phase !== "REDEAL") {
    const action = botAction(state, random);
    const next = reduceDeal(state, action);
    if (next === state) throw new Error(`Rejected bot action ${JSON.stringify(action)}`);
    trace.actions.push(action);
    trace.states.push(next);
    state = next;
  }
  return trace;
}

describe("replayable seeded full games", () => {
  it("replays an identical match from the same seed and action log", () => {
    const first = playMatch(4242, 0, 501);
    const second = playMatch(4242, 0, 501);
    expect(first.actions).toEqual(second.actions);
    expect(first.match).toEqual(second.match);

    // Re-applying the recorded log through a fresh match yields the same final state.
    let replay = createMatch(4242, 0, 501);
    for (const action of first.actions) replay = reduceMatch(replay, action);
    expect(replay).toEqual(first.match);
  });

  it.each([[501], [1001]] as const)("finishes a %i-point match with a winner at or above the target", (target) => {
    for (const seed of [1, 7, 99, 2026]) {
      const { match, history } = playMatch(seed, (seed % 4) as Seat, target);
      expect(match.winner).not.toBeNull();
      expect(match.teamScores[match.winner!]).toBeGreaterThanOrEqual(target);
      expect(match.teamScores[match.winner!]).toBeGreaterThan(match.teamScores[match.winner === 0 ? 1 : 0]);
      // Scores never decrease and the dealer rotates by exactly one seat per completed or null deal.
      for (let i = 1; i < history.length; i++) {
        const before = history[i - 1], after = history[i];
        expect(after.teamScores[0]).toBeGreaterThanOrEqual(before.teamScores[0]);
        expect(after.teamScores[1]).toBeGreaterThanOrEqual(before.teamScores[1]);
        if (after.completedDeals !== before.completedDeals && after.winner === null) {
          expect(after.dealer).toBe((before.dealer + 1) % 4);
          expect(after.activeDeal.suspendedPoints).toBe(after.suspendedPoints);
        }
      }
    }
  });
});

describe("property: every seeded deal respects the rules invariants", () => {
  const seeds = Array.from({ length: 150 }, (_, i) => i * 7919 + 13);

  it("deals, plays and scores 150 random deals without breaking an invariant", () => {
    let resolvedCount = 0;
    for (const seed of seeds) {
      const dealer = (seed % 4) as Seat;
      const suspended = seed % 5 === 0 ? (seed % 97) : 0;
      const { states } = playDeal(createDeal(seed, dealer, suspended), seed ^ 0x5a5a);
      const initial = states[0];
      const final = states[states.length - 1];

      // Initial distribution: 5 cards each, one up-card, 11 hidden stock cards.
      for (const seat of SEATS) expect(initial.hands[seat]).toHaveLength(5);
      expect(initial.deck).toHaveLength(11);
      expect(initial.upCard).not.toBeNull();

      if (final.phase === "REDEAL") {
        expect(final.roundScore).toBeNull();
        expect(final.suspendedPoints).toBe(suspended);
        continue;
      }
      resolvedCount++;

      const afterBidding = states.find(s => s.phase === "TRICK_PLAY")!;
      const allCards = [...afterBidding.deck, ...SEATS.flatMap(seat => afterBidding.hands[seat])];
      expect(afterBidding.deck).toHaveLength(0);
      for (const seat of SEATS) expect(afterBidding.hands[seat]).toHaveLength(8);
      expect(new Set(allCards.map(c => c.id)).size).toBe(32);
      expect(afterBidding.hands[afterBidding.declarer!].some(c => c.id === initial.upCard!.id)).toBe(true);
      expect(afterBidding.currentPlayer).toBe((afterBidding.dealer + 1) % 4);

      // Sanitized views never leak another player's hand or the stock.
      for (const state of states) {
        for (const seat of SEATS) {
          const view = getPlayerView(state, seat) as Record<string, unknown>;
          expect(view.hands).toBeUndefined();
          expect(view.deck).toBeUndefined();
          expect(view.privateDetectedAnnouncements).toBeUndefined();
          expect(view.declaredAnnouncements).toBeUndefined();
          if (!state.announcementsRevealed) expect(view.revealedAnnouncements).toEqual([]);
        }
      }

      const trump = final.trumpSuit!;
      const captured = [...final.capturedCards[0], ...final.capturedCards[1]];
      expect(new Set(captured.map(c => c.id)).size).toBe(32);
      expect(final.tricksWon[0] + final.tricksWon[1]).toBe(8);
      expect(final.capturedCards[0]).toHaveLength(final.tricksWon[0] * 4);
      expect(captured.reduce((sum, c) => sum + cardPoints(c, trump), 0)).toBe(152);
      for (const seat of SEATS) expect(final.hands[seat]).toHaveLength(0);

      // Belot is awarded exactly to the holders of trump K+Q, who always play both cards by the end.
      const holders = SEATS.filter(seat =>
        afterBidding.hands[seat].some(c => c.suit === trump && c.rank === "K") &&
        afterBidding.hands[seat].some(c => c.suit === trump && c.rank === "Q"));
      expect([...final.belotPlayers].sort()).toEqual(holders);
      expect(final.belotPendingPlayers).toEqual([]);

      // Validated announcements always come from a single team and are a subset of declared ones.
      const teams = new Set(final.validatedAnnouncements.map(a => a.team));
      expect(teams.size).toBeLessThanOrEqual(1);
      for (const a of final.validatedAnnouncements) expect(final.declaredAnnouncements).toContainEqual(a);

      const score = final.roundScore!;
      const declarer = final.declarerTeam!;
      const defender: TeamId = declarer === 0 ? 1 : 0;
      const award = (team: TeamId) => team === 0 ? score.pointsAwardedToTeam0 : score.pointsAwardedToTeam1;
      const total = (team: TeamId) => team === 0 ? score.team0 : score.team1;
      const declaredPot = [...final.declaredAnnouncements].reduce((s, a) => s + a.points, 0)
        + final.belotPlayers.length * 20;
      expect(score.pointsAwardedToTeam0).toBeGreaterThanOrEqual(0);
      expect(score.pointsAwardedToTeam1).toBeGreaterThanOrEqual(0);
      expect(score.newSuspendedPoints).toBe(final.suspendedPoints);

      if (score.isCapot) {
        expect(Math.max(final.tricksWon[0], final.tricksWon[1])).toBe(8);
      } else {
        const validPot = final.validatedAnnouncements.reduce((s, a) => s + a.points, 0) + final.belotPlayers.length * 20;
        expect(score.team0 + score.team1).toBe(162 + validPot);
      }

      if (score.outcome === "FAIT") {
        expect(total(declarer)).toBeGreaterThan(total(defender));
        expect(award(declarer)).toBe(total(declarer) + suspended);
        expect(final.suspendedPoints).toBe(0);
      } else if (score.outcome === "CHUTE") {
        expect(award(declarer)).toBe(0);
        const base = score.isCapot ? 250 : 162;
        expect(award(defender)).toBe(base + declaredPot + suspended);
        expect(final.suspendedPoints).toBe(0);
      } else {
        expect(score.outcome).toBe("ATARNAT");
        expect(total(declarer)).toBe(total(defender));
        expect(award(declarer)).toBe(0);
        expect(award(defender)).toBe(total(defender));
        expect(final.suspendedPoints).toBe(suspended + total(declarer));
      }
    }
    expect(resolvedCount).toBeGreaterThan(100);
  });

  it("rejects every action from a player who is not on turn", () => {
    for (const seed of seeds.slice(0, 30)) {
      const { states, actions } = playDeal(createMatch(seed, 0, 501).activeDeal, seed);
      states.slice(0, -1).forEach((state, index) => {
        const action = actions[index];
        if (!("player" in action)) return;
        const intruder = SEATS.find(seat => seat !== state.currentPlayer)!;
        expect(reduceDeal(state, { ...action, player: intruder } as DealAction)).toBe(state);
      });
    }
  });

  it("rejects declaring an announcement the player does not hold", () => {
    for (const seed of seeds.slice(0, 40)) {
      const { states } = playDeal(createMatch(seed, 1, 501).activeDeal, seed);
      const start = states.find(s => s.phase === "TRICK_PLAY");
      if (!start) continue;
      const player = start.currentPlayer;
      const held = start.privateDetectedAnnouncements.filter(a => a.player === player).map(a => a.type);
      const missing = (["TERT", "CINCIZECI", "O_SUTA", "CAREU"] as AnnouncementType[]).find(t => !held.includes(t));
      if (!missing) continue;
      expect(reduceDeal(start, { type: "DECLARE", player, announcements: [missing] })).toBe(start);
    }
  });

  it("uses the full 32-card deck with no duplicates for any seed", () => {
    const ids = makeDeck().map(c => c.id).sort();
    for (const seed of seeds) {
      const deal = createMatch(seed, 0, 501).activeDeal;
      const all = [...deal.deck, deal.upCard!, ...SEATS.flatMap(s => deal.hands[s])].map(c => c.id).sort();
      expect(all).toEqual(ids);
      expect(teamOf(deal.dealer)).toBe(deal.dealer % 2);
    }
  });
});

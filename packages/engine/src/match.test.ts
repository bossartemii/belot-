import { describe, expect, it } from "vitest";
import { createMatch, reduceMatch } from "./match";
import { makeDeck } from "./index";

describe("match wrapper", () => {
  it("starts with the configured target and initial dealer", () => {
    const match = createMatch(100, 2, 1001);
    expect(match.target).toBe(1001);
    expect(match.dealer).toBe(2);
    expect(match.teamScores).toEqual({ 0: 0, 1: 0 });
    expect(match.activeDeal.dealer).toBe(2);
  });

  it("rotates the dealer after a null deal without awarding points", () => {
    let match = createMatch(100, 2, 501);
    for (let i = 0; i < 8; i++) {
      match = reduceMatch(match, { type: "BID", player: match.activeDeal.currentPlayer, choice: "PASS" });
    }
    expect(match.dealer).toBe(3);
    expect(match.activeDeal.dealer).toBe(3);
    expect(match.activeDeal.phase).toBe("BIDDING_ROUND_1");
    expect(match.teamScores).toEqual({ 0: 0, 1: 0 });
    expect(match.completedDeals).toBe(1);
  });

  it("does not mutate the original state when an action is invalid", () => {
    const match = createMatch(100, 0, 501);
    const unchanged = reduceMatch(match, { type: "PLAY_CARD", player: match.activeDeal.currentPlayer, cardId: "clubs-7" });
    expect(unchanged).toBe(match);
    expect(match.activeDeal.phase).toBe("BIDDING_ROUND_1");
  });
});

describe("server-injected shuffled decks", () => {
  const ordered = makeDeck();

  it("deals from the injected deck instead of the seed", () => {
    const match = createMatch(100, 0, 501, { shuffledDeck: ordered });
    // Packets of 3 then 2, starting left of dealer 0: seat 1 gets cards 0-2 then 12-13; card 20 is turned up.
    expect(match.activeDeal.hands[1].map(c => c.id)).toEqual(["clubs-7", "clubs-8", "clubs-9", "diamonds-J", "diamonds-Q"]);
    expect(match.activeDeal.hands[0].map(c => c.id)).toEqual(["diamonds-8", "diamonds-9", "diamonds-10", "hearts-9", "hearts-10"]);
    expect(match.activeDeal.upCard?.id).toBe("hearts-J");
  });

  it("uses the injected deck for the next deal after a redeal", () => {
    let match = createMatch(100, 0, 501);
    const reversed = [...ordered].reverse();
    for (let i = 0; i < 8; i++) {
      match = reduceMatch(match, { type: "BID", player: match.activeDeal.currentPlayer, choice: "PASS" }, { shuffledDeck: reversed });
    }
    expect(match.activeDeal.dealer).toBe(1);
    expect(match.activeDeal.hands[2][0].id).toBe("spades-A");
  });

  it("rejects a deck that is not a full 32-card permutation", () => {
    expect(() => createMatch(1, 0, 501, { shuffledDeck: ordered.slice(1) })).toThrow();
    expect(() => createMatch(1, 0, 501, { shuffledDeck: [...ordered.slice(1), ordered[2]] })).toThrow();
  });
});

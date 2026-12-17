import { describe, expect, it } from "vitest";
import {
  compareAnnouncementDominance, createDeal, filterValidAnnouncements, reduceDeal, resolveDealScores,
  type Announcement, type AnnouncementType, type DealState
} from "./deal";
import { cardPoints, makeDeck, type Card, type Rank, type Seat, type Suit } from "./index";

const trump: Suit = "spades";
const card = (suit: Suit, rank: Rank): Card => ({ suit, rank, id: `${suit}-${rank}` });

let nextId = 0;
function ann(type: AnnouncementType, rank: Rank, player: Seat, suit?: Suit): Announcement {
  const points = type === "TERT" ? 20 : type === "CINCIZECI" ? 50 : type === "O_SUTA" ? 100
    : rank === "J" ? 200 : rank === "9" ? 150 : 100;
  return { id: `a${nextId++}`, player, team: (player % 2) as 0 | 1, type, rank, suit, points };
}

describe("announcement dominance — exhaustive ordering", () => {
  // Ascending order of strength, per belot.md §5.
  const ladder: Announcement[] = [
    ...(["9", "10", "J", "Q"] as Rank[]).map(r => ann("TERT", r, 0, "hearts")),
    ann("TERT", "K", 0, "hearts"), ann("TERT", "A", 0, "hearts"),
    ...(["10", "J", "Q", "K", "A"] as Rank[]).map(r => ann("CINCIZECI", r, 0, "hearts")),
    ...(["J", "Q", "K", "A"] as Rank[]).map(r => ann("O_SUTA", r, 0, "hearts")),
    ann("CAREU", "Q", 0), ann("CAREU", "K", 0), ann("CAREU", "10", 0), ann("CAREU", "A", 0),
    ann("CAREU", "9", 0), ann("CAREU", "J", 0)
  ];

  it("is a strict total order along the ladder and antisymmetric for every pair", () => {
    for (let i = 0; i < ladder.length; i++) {
      for (let j = 0; j < ladder.length; j++) {
        const cmp = Math.sign(compareAnnouncementDominance(ladder[i], ladder[j], trump));
        expect(cmp).toBe(Math.sign(i - j));
        expect(Math.sign(compareAnnouncementDominance(ladder[j], ladder[i], trump))).toBe(-cmp || 0);
      }
    }
  });

  it("every Careu beats the longest sequence, even a 100-point Careu against an O sută", () => {
    const longest = ann("O_SUTA", "A", 0, trump);
    for (const rank of ["Q", "K", "10", "A", "9", "J"] as Rank[]) {
      expect(compareAnnouncementDominance(ann("CAREU", rank, 1), longest, trump)).toBeGreaterThan(0);
    }
  });

  it("length beats rank: a low Cincizeci beats the highest Terț", () => {
    expect(compareAnnouncementDominance(ann("CINCIZECI", "10", 0, "clubs"), ann("TERT", "A", 1, trump), trump)).toBeGreaterThan(0);
  });

  it("equal sequences: trump wins, two equal plain sequences tie", () => {
    expect(compareAnnouncementDominance(ann("CINCIZECI", "K", 0, trump), ann("CINCIZECI", "K", 1, "hearts"), trump)).toBeGreaterThan(0);
    expect(compareAnnouncementDominance(ann("CINCIZECI", "K", 0, "clubs"), ann("CINCIZECI", "K", 1, "hearts"), trump)).toBe(0);
  });

  it("a trump sequence never beats a longer or higher plain one", () => {
    expect(compareAnnouncementDominance(ann("TERT", "A", 0, trump), ann("CINCIZECI", "10", 1, "clubs"), trump)).toBeLessThan(0);
    expect(compareAnnouncementDominance(ann("TERT", "K", 0, trump), ann("TERT", "A", 1, "clubs"), trump)).toBeLessThan(0);
  });
});

describe("filterValidAnnouncements", () => {
  it("keeps every announcement of the team with the single best one, including its weaker ones", () => {
    const items = [ann("TERT", "9", 0, "clubs"), ann("CINCIZECI", "A", 2, "hearts"), ann("O_SUTA", "K", 1, "clubs"), ann("TERT", "A", 3, "diamonds")];
    expect(filterValidAnnouncements(items, trump).map(a => a.player)).toEqual([1, 3]);
  });

  it("compares the best of each team, not the sum of points", () => {
    const items = [ann("CINCIZECI", "A", 0, "clubs"), ann("CINCIZECI", "K", 2, "hearts"), ann("O_SUTA", "J", 1, "diamonds")];
    expect(filterValidAnnouncements(items, trump).map(a => a.team)).toEqual([1]);
  });

  it("belot.md §5: identical best plain sequences cancel both teams (none counts)", () => {
    const items = [ann("TERT", "Q", 0, "clubs"), ann("TERT", "Q", 1, "hearts")];
    expect(filterValidAnnouncements(items, trump)).toEqual([]);
  });

  it("returns a single team's announcements unchanged and handles no announcements", () => {
    const own = [ann("TERT", "Q", 1, "clubs"), ann("CAREU", "K", 3)];
    expect(filterValidAnnouncements(own, trump)).toEqual(own);
    expect(filterValidAnnouncements([], trump)).toEqual([]);
  });

  it("is independent of input order", () => {
    const items = [ann("TERT", "A", 0, "clubs"), ann("CAREU", "Q", 1), ann("O_SUTA", "A", 2, "hearts"), ann("TERT", "9", 3, "diamonds")];
    const expected = filterValidAnnouncements(items, trump).map(a => a.id).sort();
    for (const permutation of [[...items].reverse(), [items[2], items[0], items[3], items[1]]]) {
      expect(filterValidAnnouncements(permutation, trump).map(a => a.id).sort()).toEqual(expected);
    }
  });
});

/**
 * Builds a deal in which the cards dealt after bidding are fully controlled:
 * `finalHands` is what each seat holds after the declarer (seat 1, dealer 0) takes the up-card.
 */
function controlledDeal(finalHands: Record<Seat, Card[]>, upCard: Card): DealState {
  const base = createDeal(1, 0);
  const order: Seat[] = [1, 2, 3, 0];
  const initialHands: Record<Seat, Card[]> = { 0: [], 1: [], 2: [], 3: [] };
  const stock: Card[] = [];
  const remaining: Record<Seat, Card[]> = {
    0: [...finalHands[0]], 1: finalHands[1].filter(c => c.id !== upCard.id), 2: [...finalHands[2]], 3: [...finalHands[3]]
  };
  for (const seat of order) initialHands[seat] = remaining[seat].splice(0, 5);
  for (const seat of order) stock.push(...remaining[seat].splice(0));
  return { ...base, hands: initialHands, deck: stock, upCard, currentPlayer: 1 };
}

function take(state: DealState): DealState {
  return reduceDeal(state, { type: "BID", player: 1, choice: "TAKE" });
}

const deck = makeDeck();
const pick = (ids: string[]) => ids.map(id => deck.find(c => c.id === id)!);

describe("announcement detection after the final distribution", () => {
  const hands: Record<Seat, Card[]> = {
    // Seat 1: hearts 10-J-Q-K-A -> one O sută (the isolated hearts-7 does not extend it).
    1: pick(["hearts-10", "hearts-J", "hearts-Q", "hearts-K", "hearts-A", "hearts-7", "clubs-7", "diamonds-7"]),
    // Seat 2: four Nines plus a clubs 9-10-J Terț.
    2: pick(["clubs-9", "diamonds-9", "spades-9", "hearts-9", "clubs-10", "clubs-J", "hearts-8", "spades-7"]),
    // Seat 3: four-card Cincizeci in spades and nothing else.
    3: pick(["spades-10", "spades-J", "spades-Q", "spades-K", "clubs-8", "diamonds-8", "diamonds-10", "diamonds-J"]),
    0: pick(["clubs-Q", "clubs-K", "clubs-A", "diamonds-Q", "diamonds-K", "diamonds-A", "spades-8", "spades-A"])
  };
  const state = take(controlledDeal(hands, hands[1][4]));

  it("distributes the controlled hands exactly", () => {
    expect(state.phase).toBe("TRICK_PLAY");
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      expect(state.hands[seat].map(c => c.id).sort()).toEqual(hands[seat].map(c => c.id).sort());
    }
  });

  it("detects the longest run as a single O sută ending at the highest card", () => {
    const seat1 = state.privateDetectedAnnouncements.filter(a => a.player === 1);
    expect(seat1).toHaveLength(1);
    expect(seat1[0]).toMatchObject({ type: "O_SUTA", rank: "A", suit: "hearts", points: 100 });
  });

  it("detects Careu of Nines (150) and a Terț in the same hand", () => {
    const seat2 = state.privateDetectedAnnouncements.filter(a => a.player === 2);
    expect(seat2).toContainEqual(expect.objectContaining({ type: "CAREU", rank: "9", points: 150 }));
    expect(seat2).toContainEqual(expect.objectContaining({ type: "TERT", rank: "J", suit: "clubs", points: 20 }));
  });

  it("detects a Cincizeci and two separate Terț runs", () => {
    expect(state.privateDetectedAnnouncements.filter(a => a.player === 3).map(a => a.type)).toEqual(["CINCIZECI"]);
    expect(state.privateDetectedAnnouncements.filter(a => a.player === 0).map(a => `${a.type}-${a.suit}`).sort())
      .toEqual(["TERT-clubs", "TERT-diamonds"]);
  });

  it("never awards points for four Sevens or four Eights", () => {
    const sevens: Record<Seat, Card[]> = {
      1: pick(["clubs-7", "diamonds-7", "hearts-7", "spades-7", "clubs-8", "diamonds-8", "hearts-8", "spades-8"]),
      2: pick(["clubs-9", "clubs-J", "diamonds-10", "diamonds-Q", "hearts-9", "hearts-J", "spades-10", "spades-Q"]),
      3: pick(["clubs-10", "clubs-Q", "diamonds-9", "diamonds-J", "hearts-10", "hearts-Q", "spades-9", "spades-J"]),
      0: pick(["clubs-K", "clubs-A", "diamonds-K", "diamonds-A", "hearts-K", "hearts-A", "spades-K", "spades-A"])
    };
    const dealt = take(controlledDeal(sevens, sevens[1][0]));
    expect(dealt.privateDetectedAnnouncements.filter(a => a.player === 1)).toEqual([]);
    expect(dealt.privateDetectedAnnouncements.filter(a => a.player === 0).map(a => a.rank).sort()).toEqual(["A", "K"]);
  });
});

describe("Belot / Rebelot edge cases", () => {
  // Declarer seat 1 takes spades. Seat 1 holds trump K+Q.
  const hands: Record<Seat, Card[]> = {
    1: pick(["spades-K", "spades-Q", "spades-7", "hearts-7", "hearts-8", "clubs-7", "clubs-8", "diamonds-7"]),
    2: pick(["hearts-A", "hearts-10", "hearts-K", "hearts-Q", "clubs-A", "clubs-10", "diamonds-A", "diamonds-10"]),
    3: pick(["spades-J", "spades-9", "spades-A", "spades-10", "hearts-J", "hearts-9", "clubs-J", "clubs-9"]),
    0: pick(["spades-8", "clubs-K", "clubs-Q", "diamonds-K", "diamonds-Q", "diamonds-J", "diamonds-9", "diamonds-8"])
  };
  const start = take(controlledDeal(hands, hands[1][0]));

  // During the first trick each player must register an (empty) announcement intent on their own turn.
  const play = (state: DealState, player: Seat, cardId: Card["id"]): DealState => {
    let s = state;
    if (s.completedTricksCount === 0 && !s.declarationPlayers.includes(player)) {
      s = reduceDeal(s, { type: "DECLARE", player, announcements: [] });
    }
    const next = reduceDeal(s, { type: "PLAY_CARD", player, cardId });
    expect(next).not.toBe(s);
    return next.phase === "TRICK_SETTLED" ? reduceDeal(next, { type: "ADVANCE_TRICK" }) : next;
  };

  it("refuses a first-trick card from a player who has not registered an announcement intent", () => {
    expect(reduceDeal(start, { type: "PLAY_CARD", player: 1, cardId: "spades-K" })).toBe(start);
  });

  it("marks Belot pending on the first trump honour and confirms it on the second", () => {
    expect(start.trumpSuit).toBe("spades");
    let s = start;
    s = play(s, 1, "spades-K");
    expect(s.belotPendingPlayers).toEqual([1]);
    expect(s.belotPlayers).toEqual([]);
    s = play(s, 2, "hearts-A");          // void in spades, partner of nobody winning: no trump -> free
    s = play(s, 3, "spades-J");          // must overtrump
    s = play(s, 0, "spades-8");          // must follow trump
    expect(s.completedTricksCount).toBe(1);
    expect(s.currentPlayer).toBe(3);
    s = play(s, 3, "spades-9");
    s = play(s, 0, "clubs-K");
    s = play(s, 1, "spades-Q");          // Rebelot
    expect(s.belotPlayers).toEqual([1]);
    expect(s.belotPendingPlayers).toEqual([]);
  });

  it("does not award Belot to a player who held only one of the two trump honours", () => {
    let s = start;
    s = play(s, 1, "spades-7");
    s = play(s, 2, "hearts-A");
    s = play(s, 3, "spades-J");
    s = play(s, 0, "spades-8");
    expect(s.belotPendingPlayers).toEqual([]);
    expect(s.belotPlayers).toEqual([]);
  });

  it("Belot survives when the opponents' announcements dominate and cancel the holder's team", () => {
    const resolved = resolveDealScores({
      ...start,
      capturedCards: { 0: deck.slice(0, 16), 1: deck.slice(16) },
      tricksWon: { 0: 4, 1: 4 },
      lastTrickWinner: 1,
      declaredAnnouncements: [ann("CAREU", "J", 0), ann("TERT", "A", 1, "hearts")],
      validatedAnnouncements: filterValidAnnouncements([ann("CAREU", "J", 0), ann("TERT", "A", 1, "hearts")], "spades"),
      belotPlayers: [1]
    });
    // Team 1's Terț is cancelled, its Belot is not: 20 points stay on team 1's total.
    const cards1 = deck.slice(16).reduce((sum, c) => sum + cardPoints(c, "spades"), 0) + 10;
    expect(resolved.roundScore?.team1).toBe(cards1 + 20);
    expect(resolved.roundScore?.team0).toBe(162 - cards1 + 200);
  });

  it("defenders keep their Belot when the attackers make Capot", () => {
    const resolved = resolveDealScores({ ...start, tricksWon: { 0: 0, 1: 8 }, belotPlayers: [0, 1] });
    expect(resolved.roundScore?.outcome).toBe("FAIT");
    expect(resolved.roundScore?.pointsAwardedToTeam1).toBe(270);
    expect(resolved.roundScore?.pointsAwardedToTeam0).toBe(20);
  });
});

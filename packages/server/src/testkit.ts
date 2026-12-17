import { legalCards, makeDeck, seededRandom, shuffle, SUITS, type Seat } from "@belot/engine";
import type { RoomDeps } from "./randomness";
import type { ClientMessage, RoomView } from "./protocol";

/** Deterministic clock and randomness for tests. */
export function fakeDeps(seed = 1): RoomDeps & { clock: { t: number }; advance: (ms: number) => void } {
  const random = seededRandom(seed);
  const clock = { t: 1_000_000 };
  let tokens = 0;
  return {
    clock,
    advance: (ms) => { clock.t += ms; },
    now: () => clock.t,
    randomInt: (max) => Math.floor(random() * max),
    shuffledDeck: () => shuffle(makeDeck(), random),
    token: () => `test-token-${String(++tokens).padStart(8, "0")}`
  };
}

/** A legal intent computed only from what this seat is allowed to see. */
export function botIntent(view: RoomView, random: () => number): ClientMessage | null {
  const m = view.match;
  if (!m || view.status !== "PLAYING" || m.deal.currentPlayer !== view.you) return null;
  const deal = m.deal;
  switch (deal.phase) {
    case "BIDDING_ROUND_1":
      return { t: "bid", choice: random() < 0.4 ? "TAKE" : "PASS" };
    case "BIDDING_ROUND_2": {
      if (random() < 0.4) return { t: "bid", choice: "PASS" };
      const suits = SUITS.filter(s => s !== deal.upCard?.suit);
      return { t: "bid", choice: { suit: suits[Math.floor(random() * suits.length)] } };
    }
    case "TRICK_PLAY": {
      if (deal.completedTricksCount === 0 && !deal.declarationPlayers.includes(view.you as Seat)) {
        return { t: "declare", announcements: [] };
      }
      const legal = legalCards(deal.ownHand, deal.currentTrick, deal.trumpSuit!);
      return { t: "play", cardId: legal[Math.floor(random() * legal.length)].id };
    }
    default:
      return null;
  }
}

import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { makeDeck, type Card } from "@belot/engine";
import { CODE_ALPHABET, CODE_LENGTH } from "./protocol";

/** Sources of randomness and time, injected so rooms can be tested deterministically. */
export type RoomDeps = Readonly<{
  now: () => number;
  randomInt: (maxExclusive: number) => number;
  shuffledDeck: () => Card[];
  token: () => string;
}>;

/** Fisher–Yates over a CSPRNG: hands cannot be reconstructed from a player's own cards. */
export function cryptoShuffledDeck(): Card[] {
  const deck = makeDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export const cryptoDeps: RoomDeps = {
  now: () => Date.now(),
  randomInt: (max) => randomInt(max),
  shuffledDeck: cryptoShuffledDeck,
  token: () => randomBytes(24).toString("base64url")
};

export function roomCode(random: (max: number) => number): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[random(CODE_ALPHABET.length)]).join("");
}

export function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

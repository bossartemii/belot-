import type { AnnouncementType, PlayerDealView, TeamId } from "@belot/engine/deal";
import type { MatchTarget } from "@belot/engine/match";
import { SUITS, type Card, type Seat, type Suit } from "@belot/engine";

/** Messages a client may send. Every field is re-validated by `parseClientMessage`. */
export type ClientMessage =
  | Readonly<{ t: "create"; name: string; target: MatchTarget }>
  | Readonly<{ t: "join"; code: string; name: string; seat?: Seat }>
  | Readonly<{ t: "resume"; code: string; token: string }>
  | Readonly<{ t: "seat"; seat: Seat }>
  | Readonly<{ t: "leave" }>
  | Readonly<{ t: "bid"; choice: "PASS" | "TAKE" | Readonly<{ suit: Suit }> }>
  | Readonly<{ t: "declare"; announcements: readonly AnnouncementType[] }>
  | Readonly<{ t: "play"; cardId: Card["id"] }>
  | Readonly<{ t: "ping" }>;

export type ErrorCode =
  | "BAD_MESSAGE" | "RATE_LIMITED" | "ROOM_NOT_FOUND" | "ROOM_FULL" | "SEAT_TAKEN" | "BAD_TOKEN"
  | "NOT_IN_ROOM" | "ALREADY_IN_ROOM" | "NOT_WAITING" | "NOT_PLAYING" | "ILLEGAL_ACTION" | "SERVER_FULL";

export type PlayerSlot = Readonly<{ seat: Seat; name: string; connected: boolean }>;
export type RoomStatus = "WAITING" | "PLAYING" | "FINISHED";
export type RoundSummary = NonNullable<PlayerDealView["roundScore"]>;

/** Everything one seat is allowed to see. Built only from the engine's sanitized player view. */
export type RoomView = Readonly<{
  code: string;
  target: MatchTarget;
  status: RoomStatus;
  you: Seat;
  players: readonly (PlayerSlot | null)[];
  match: Readonly<{
    teamScores: Readonly<Record<TeamId, number>>;
    dealer: Seat;
    suspendedPoints: number;
    completedDeals: number;
    winner: TeamId | null;
    lastRound: RoundSummary | null;
    deal: PlayerDealView;
    /** Epoch ms after which the server acts for the seat on turn. */
    turnDeadline: number | null;
  }> | null;
}>;

export type ServerMessage =
  | Readonly<{ t: "joined"; code: string; seat: Seat; token: string }>
  | Readonly<{ t: "state"; view: RoomView }>
  | Readonly<{ t: "left" }>
  | Readonly<{ t: "error"; code: ErrorCode; message: string }>
  | Readonly<{ t: "pong" }>;

const SEATS = [0, 1, 2, 3] as const;
const ANNOUNCEMENTS: readonly AnnouncementType[] = ["TERT", "CINCIZECI", "O_SUTA", "CAREU"];
const RANKS = ["7", "8", "9", "10", "J", "Q", "K", "A"];
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isSeat = (v: unknown): v is Seat => SEATS.includes(v as Seat);
const isSuit = (v: unknown): v is Suit => SUITS.includes(v as Suit);
const isCode = (v: unknown): v is string =>
  typeof v === "string" && v.length === CODE_LENGTH && [...v].every(ch => CODE_ALPHABET.includes(ch));

/** Trims, strips control characters and limits a display name to 20 characters. */
export function sanitizeName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const clean = v.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  const chars = [...clean];
  if (chars.length === 0) return null;
  return chars.slice(0, 20).join("");
}

/** Parses untrusted input. Returns null for anything that is not exactly a known message. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!isObject(data) || typeof data.t !== "string") return null;
  switch (data.t) {
    case "create": {
      const name = sanitizeName(data.name);
      if (!name || (data.target !== 501 && data.target !== 1001)) return null;
      return { t: "create", name, target: data.target };
    }
    case "join": {
      const name = sanitizeName(data.name);
      const code = typeof data.code === "string" ? data.code.toUpperCase() : null;
      if (!name || !isCode(code)) return null;
      if (data.seat !== undefined && !isSeat(data.seat)) return null;
      return data.seat === undefined ? { t: "join", code, name } : { t: "join", code, name, seat: data.seat };
    }
    case "resume": {
      const code = typeof data.code === "string" ? data.code.toUpperCase() : null;
      if (!isCode(code) || typeof data.token !== "string" || data.token.length < 16 || data.token.length > 64) return null;
      return { t: "resume", code, token: data.token };
    }
    case "seat":
      return isSeat(data.seat) ? { t: "seat", seat: data.seat } : null;
    case "leave":
      return { t: "leave" };
    case "ping":
      return { t: "ping" };
    case "bid": {
      const c = data.choice;
      if (c === "PASS" || c === "TAKE") return { t: "bid", choice: c };
      if (isObject(c) && Object.keys(c).length === 1 && isSuit(c.suit)) return { t: "bid", choice: { suit: c.suit } };
      return null;
    }
    case "declare": {
      const list = data.announcements;
      if (!Array.isArray(list) || list.length > 8 || !list.every(a => ANNOUNCEMENTS.includes(a))) return null;
      return { t: "declare", announcements: [...list] as AnnouncementType[] };
    }
    case "play": {
      if (typeof data.cardId !== "string") return null;
      const [suit, rank, extra] = data.cardId.split("-");
      if (extra !== undefined || !isSuit(suit) || !RANKS.includes(rank)) return null;
      return { t: "play", cardId: data.cardId as Card["id"] };
    }
    default:
      return null;
  }
}

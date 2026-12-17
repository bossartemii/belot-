import { legalCards, type Seat } from "@belot/engine";
import { getPlayerView, type DealAction, type DealState } from "@belot/engine/deal";
import { createMatch, reduceMatch, type MatchState, type MatchTarget } from "@belot/engine/match";
import type { ClientMessage, ErrorCode, PlayerSlot, RoomStatus, RoomView } from "./protocol";
import { sameToken, type RoomDeps } from "./randomness";

export type RoomConfig = Readonly<{
  /** Time a connected player has for one decision. */
  turnMs: number;
  /** Time before the server acts for a disconnected player on turn. */
  disconnectedTurnMs: number;
  /** Pause on a completed trick so every client can show it before it is captured. */
  settleMs: number;
  /** A disconnected player's seat is freed after this long while the room is still waiting. */
  waitingSeatGraceMs: number;
}>;

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  turnMs: 30_000,
  disconnectedTurnMs: 8_000,
  settleMs: 1_200,
  waitingSeatGraceMs: 60_000
};

type Player = { name: string; token: string; connected: boolean; disconnectedAt: number | null };
export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };
const fail = (code: ErrorCode, message: string): Result<never> => ({ ok: false, code, message });

export type GameIntent = Extract<ClientMessage, { t: "bid" | "declare" | "play" }>;

const SEATS: readonly Seat[] = [0, 1, 2, 3];

/**
 * One table. Pure apart from the injected clock and randomness: the network layer calls
 * `tick()` at `nextWakeAt()` and broadcasts `viewFor(seat)` whenever a method reports a change.
 */
export class Room {
  readonly code: string;
  readonly target: MatchTarget;
  private readonly players: (Player | null)[] = [null, null, null, null];
  private match: MatchState | null = null;
  private turnDeadline: number | null = null;
  private settleAt: number | null = null;
  lastActivity: number;

  constructor(code: string, target: MatchTarget, private readonly deps: RoomDeps,
    private readonly config: RoomConfig = DEFAULT_ROOM_CONFIG) {
    this.code = code;
    this.target = target;
    this.lastActivity = deps.now();
  }

  get status(): RoomStatus {
    if (!this.match) return "WAITING";
    return this.match.winner === null ? "PLAYING" : "FINISHED";
  }

  get connectedCount(): number {
    return this.players.filter(p => p?.connected).length;
  }

  /** Takes the requested seat, or the first free one. Starts the match on the fourth player. */
  join(name: string, seat?: Seat): Result<{ seat: Seat; token: string }> {
    if (this.status !== "WAITING") return fail("NOT_WAITING", "The match has already started");
    const chosen = seat ?? SEATS.find(s => this.players[s] === null);
    if (chosen === undefined) return fail("ROOM_FULL", "All four seats are taken");
    if (this.players[chosen]) return fail("SEAT_TAKEN", "That seat is taken");
    const token = this.deps.token();
    this.players[chosen] = { name, token, connected: true, disconnectedAt: null };
    this.touch();
    if (SEATS.every(s => this.players[s])) this.start();
    return { ok: true, value: { seat: chosen, token } };
  }

  /** Restores a seat from its secret token. Never reveals which seat a wrong token was close to. */
  resume(token: string): Result<Seat> {
    const seat = SEATS.find(s => this.players[s] && sameToken(this.players[s]!.token, token));
    if (seat === undefined) return fail("BAD_TOKEN", "Unknown or expired seat token");
    const player = this.players[seat]!;
    player.connected = true;
    player.disconnectedAt = null;
    this.touch();
    // The running deadline is kept: reconnecting must never buy extra time.
    return { ok: true, value: seat };
  }

  /** Moves a waiting player to an empty seat: this is how partnerships (0+2, 1+3) are formed. */
  changeSeat(from: Seat, to: Seat): Result<Seat> {
    if (this.status !== "WAITING") return fail("NOT_WAITING", "Seats are fixed once the match starts");
    if (from === to) return { ok: true, value: to };
    if (this.players[to]) return fail("SEAT_TAKEN", "That seat is taken");
    this.players[to] = this.players[from];
    this.players[from] = null;
    this.touch();
    return { ok: true, value: to };
  }

  /** A waiting player's leave frees the seat; during a match the server keeps playing for them. */
  leave(seat: Seat): void {
    if (this.status === "WAITING") this.players[seat] = null;
    else this.disconnect(seat);
    this.touch();
  }

  disconnect(seat: Seat): void {
    const player = this.players[seat];
    if (!player || !player.connected) return;
    player.connected = false;
    player.disconnectedAt = this.deps.now();
    // Shorten, never extend, the deadline of a player who drops on their own turn.
    if (this.turnDeadline !== null && this.match?.activeDeal.currentPlayer === seat) {
      this.turnDeadline = Math.min(this.turnDeadline, player.disconnectedAt + this.config.disconnectedTurnMs);
    }
  }

  /** Validates and applies a player's intent. The acting seat always comes from the connection. */
  submit(seat: Seat, intent: GameIntent): Result<null> {
    if (!this.match || this.status !== "PLAYING") return fail("NOT_PLAYING", "No match in progress");
    const action: DealAction =
      intent.t === "bid" ? { type: "BID", player: seat, choice: intent.choice }
      : intent.t === "declare" ? { type: "DECLARE", player: seat, announcements: intent.announcements }
      : { type: "PLAY_CARD", player: seat, cardId: intent.cardId };
    if (!this.apply(action)) return fail("ILLEGAL_ACTION", "That action is not allowed now");
    this.touch();
    return { ok: true, value: null };
  }

  /** Earliest time `tick` has something to do, or null. */
  nextWakeAt(): number | null {
    // Nobody at the table: the match is paused until someone resumes (idle rooms are swept).
    if (this.status === "PLAYING" && this.connectedCount === 0) return null;
    const times = [this.settleAt, this.turnDeadline];
    if (this.status === "WAITING") {
      for (const p of this.players) if (p && !p.connected && p.disconnectedAt !== null) times.push(p.disconnectedAt + this.config.waitingSeatGraceMs);
    }
    const due = times.filter((t): t is number => t !== null);
    return due.length ? Math.min(...due) : null;
  }

  /** Runs every timer that is due. Returns true if the visible state changed. */
  tick(): boolean {
    const now = this.deps.now();
    let changed = false;
    if (this.status === "WAITING") {
      SEATS.forEach(s => {
        const p = this.players[s];
        if (p && !p.connected && p.disconnectedAt !== null && now >= p.disconnectedAt + this.config.waitingSeatGraceMs) {
          this.players[s] = null;
          changed = true;
        }
      });
      return changed;
    }
    for (let guard = 0; guard < 64 && this.match && this.status === "PLAYING" && this.connectedCount > 0; guard++) {
      if (this.settleAt !== null && now >= this.settleAt) {
        this.apply({ type: "ADVANCE_TRICK" });
      } else if (this.turnDeadline !== null && now >= this.turnDeadline) {
        this.autoAct(this.match.activeDeal.currentPlayer);
      } else break;
      changed = true;
    }
    return changed;
  }

  viewFor(seat: Seat): RoomView {
    const players = this.players.map((p, s): PlayerSlot | null => p ? { seat: s as Seat, name: p.name, connected: p.connected } : null);
    const m = this.match;
    return {
      code: this.code,
      target: this.target,
      status: this.status,
      you: seat,
      players,
      match: m && {
        teamScores: m.teamScores,
        dealer: m.dealer,
        suspendedPoints: m.suspendedPoints,
        completedDeals: m.completedDeals,
        winner: m.winner,
        lastRound: m.lastResolvedDeal?.roundScore ?? null,
        deal: getPlayerView(m.activeDeal, seat),
        turnDeadline: this.turnDeadline
      }
    };
  }

  /** Test and admin hook: the authoritative state. Never send this to a client. */
  get authoritativeState(): MatchState | null {
    return this.match;
  }

  private start(): void {
    const dealer = this.deps.randomInt(4) as Seat;
    // The seed only numbers deals; every deck comes from the cryptographic shuffle.
    this.match = createMatch(this.deps.randomInt(2 ** 31), dealer, this.target, { shuffledDeck: this.deps.shuffledDeck() });
    this.scheduleTurn();
  }

  private apply(action: DealAction): boolean {
    if (!this.match) return false;
    const next = reduceMatch(this.match, action, { shuffledDeck: this.deps.shuffledDeck() });
    if (next === this.match) return false;
    this.match = next;
    this.scheduleTurn();
    return true;
  }

  /** Default move for a seat that ran out of time: pass, declare nothing, play the first legal card. */
  private autoAct(seat: Seat): void {
    const deal = this.match!.activeDeal;
    if (deal.phase === "BIDDING_ROUND_1" || deal.phase === "BIDDING_ROUND_2") {
      this.apply({ type: "BID", player: seat, choice: "PASS" });
      return;
    }
    if (deal.phase !== "TRICK_PLAY" || !deal.trumpSuit) return;
    if (deal.completedTricksCount === 0 && !deal.declarationPlayers.includes(seat)) {
      this.apply({ type: "DECLARE", player: seat, announcements: [] });
    }
    const current = this.match!.activeDeal;
    const card = legalCards(current.hands[seat], current.currentTrick, current.trumpSuit!)[0];
    this.apply({ type: "PLAY_CARD", player: seat, cardId: card.id });
  }

  private scheduleTurn(): void {
    const now = this.deps.now();
    this.settleAt = null;
    this.turnDeadline = null;
    if (!this.match || this.status !== "PLAYING") return;
    const deal: DealState = this.match.activeDeal;
    if (deal.phase === "TRICK_SETTLED") {
      this.settleAt = now + this.config.settleMs;
      return;
    }
    const actor = this.players[deal.currentPlayer];
    this.turnDeadline = now + (actor?.connected ? this.config.turnMs : this.config.disconnectedTurnMs);
  }

  private touch(): void {
    this.lastActivity = this.deps.now();
  }
}

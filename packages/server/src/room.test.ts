import { describe, expect, it } from "vitest";
import { seededRandom, type Seat } from "@belot/engine";
import { Room, type GameIntent } from "./room";
import { botIntent, fakeDeps } from "./testkit";

const config = { turnMs: 30_000, disconnectedTurnMs: 5_000, settleMs: 1_000, waitingSeatGraceMs: 60_000 };

function fullRoom(seed = 7) {
  const deps = fakeDeps(seed);
  const room = new Room("ABCDEF", 501, deps, config);
  const tokens = (["Ana", "Bogdan", "Cristi", "Dana"]).map(name => {
    const r = room.join(name);
    if (!r.ok) throw new Error(r.message);
    return r.value.token;
  });
  return { room, deps, tokens };
}

describe("lobby and seats", () => {
  it("fills seats in order, honours a requested seat and starts on the fourth player", () => {
    const room = new Room("ABCDEF", 1001, fakeDeps(), config);
    expect(room.join("A", 2)).toMatchObject({ ok: true, value: { seat: 2 } });
    expect(room.join("B", 2)).toMatchObject({ ok: false, code: "SEAT_TAKEN" });
    expect(room.join("B")).toMatchObject({ ok: true, value: { seat: 0 } });
    expect(room.join("C")).toMatchObject({ ok: true, value: { seat: 1 } });
    expect(room.status).toBe("WAITING");
    expect(room.viewFor(0).match).toBeNull();
    expect(room.join("D")).toMatchObject({ ok: true, value: { seat: 3 } });
    expect(room.status).toBe("PLAYING");
    expect(room.join("E")).toMatchObject({ ok: false, code: "NOT_WAITING" });
    expect(room.viewFor(0).target).toBe(1001);
  });

  it("lets waiting players change seat to form partnerships, but not once started", () => {
    const room = new Room("ABCDEF", 501, fakeDeps(), config);
    room.join("A"); room.join("B");
    expect(room.changeSeat(1, 2)).toMatchObject({ ok: true, value: 2 });
    expect(room.viewFor(0).players.map(p => p?.name ?? null)).toEqual(["A", null, "B", null]);
    expect(room.changeSeat(2, 0)).toMatchObject({ ok: false, code: "SEAT_TAKEN" });
    room.join("C"); room.join("D");
    expect(room.changeSeat(0, 1)).toMatchObject({ ok: false, code: "NOT_WAITING" });
  });

  it("frees a waiting seat after the grace period or an explicit leave", () => {
    const deps = fakeDeps();
    const room = new Room("ABCDEF", 501, deps, config);
    room.join("A"); room.join("B");
    room.leave(1);
    expect(room.viewFor(0).players[1]).toBeNull();
    room.disconnect(0);
    expect(room.nextWakeAt()).toBe(deps.now() + config.waitingSeatGraceMs);
    deps.advance(config.waitingSeatGraceMs);
    expect(room.tick()).toBe(true);
    expect(room.viewFor(0).players[0]).toBeNull();
  });
});

describe("authoritative play", () => {
  it("binds every intent to the caller's seat and rejects out-of-turn or illegal actions", () => {
    const { room } = fullRoom();
    const turn = room.authoritativeState!.activeDeal.currentPlayer;
    const other = ((turn + 1) % 4) as Seat;
    expect(room.submit(other, { t: "bid", choice: "PASS" })).toMatchObject({ ok: false, code: "ILLEGAL_ACTION" });
    expect(room.submit(turn, { t: "play", cardId: "clubs-7" })).toMatchObject({ ok: false, code: "ILLEGAL_ACTION" });
    expect(room.submit(turn, { t: "bid", choice: "PASS" })).toMatchObject({ ok: true });
    expect(room.authoritativeState!.activeDeal.currentPlayer).toBe(other);
  });

  it("never exposes another seat's cards, the stock or undeclared announcements", () => {
    const { room } = fullRoom();
    const state = room.authoritativeState!;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const json = JSON.stringify(room.viewFor(seat));
      for (const other of [0, 1, 2, 3] as Seat[]) {
        if (other === seat) continue;
        for (const card of state.activeDeal.hands[other]) expect(json).not.toContain(`"${card.id}"`);
      }
      for (const card of state.activeDeal.deck) expect(json).not.toContain(`"${card.id}"`);
      expect(json).not.toContain("privateDetectedAnnouncements");
      expect(json).not.toContain("\"seed\"");
      expect(room.viewFor(seat).match!.deal.ownHand).toEqual(state.activeDeal.hands[seat]);
    }
  });

  it("plays a whole match to a winner through seat-bound intents only", () => {
    const { room, deps } = fullRoom(11);
    const random = seededRandom(99);
    for (let step = 0; step < 50_000 && room.status === "PLAYING"; step++) {
      const state = room.authoritativeState!;
      if (state.activeDeal.phase === "TRICK_SETTLED") {
        deps.advance(config.settleMs);
        room.tick();
        continue;
      }
      const seat = state.activeDeal.currentPlayer;
      const intent = botIntent(room.viewFor(seat), random) as GameIntent;
      expect(room.submit(seat, intent)).toMatchObject({ ok: true });
    }
    expect(room.status).toBe("FINISHED");
    const m = room.viewFor(0).match!;
    expect(m.winner).not.toBeNull();
    expect(m.teamScores[m.winner!]).toBeGreaterThanOrEqual(501);
    expect(room.nextWakeAt()).toBeNull();
    expect(room.submit(0, { t: "bid", choice: "PASS" })).toMatchObject({ ok: false, code: "NOT_PLAYING" });
  });
});

describe("timers, disconnection and reconnection", () => {
  it("captures a settled trick after the pause", () => {
    const { room, deps } = fullRoom(3);
    const random = seededRandom(5);
    while (room.authoritativeState!.activeDeal.phase !== "TRICK_SETTLED") {
      const seat = room.authoritativeState!.activeDeal.currentPlayer;
      room.submit(seat, botIntent(room.viewFor(seat), random) as GameIntent);
    }
    expect(room.nextWakeAt()).toBe(deps.now() + config.settleMs);
    deps.advance(config.settleMs - 1);
    expect(room.tick()).toBe(false);
    deps.advance(1);
    expect(room.tick()).toBe(true);
    expect(room.authoritativeState!.activeDeal.completedTricksCount).toBe(1);
  });

  it("acts for a connected player who runs out of time", () => {
    const { room, deps } = fullRoom();
    const seat = room.authoritativeState!.activeDeal.currentPlayer;
    expect(room.viewFor(seat).match!.turnDeadline).toBe(deps.now() + config.turnMs);
    deps.advance(config.turnMs);
    expect(room.tick()).toBe(true);
    expect(room.authoritativeState!.activeDeal.currentPlayer).not.toBe(seat);
    expect(room.authoritativeState!.activeDeal.biddingPasses).toBe(1);
  });

  it("shortens the deadline of a player who disconnects on turn, and reconnecting gives no extra time", () => {
    const { room, deps, tokens } = fullRoom();
    const seat = room.authoritativeState!.activeDeal.currentPlayer;
    deps.advance(1_000);
    room.disconnect(seat);
    expect(room.nextWakeAt()).toBe(deps.now() + config.disconnectedTurnMs);
    expect(room.viewFor(0).players[seat]!.connected).toBe(false);
    expect(room.resume(tokens[seat])).toEqual({ ok: true, value: seat });
    expect(room.nextWakeAt()).toBe(deps.now() + config.disconnectedTurnMs);
    expect(room.viewFor(0).players[seat]!.connected).toBe(true);
  });

  it("auto-plays disconnected seats while anyone is connected, and pauses an empty table", () => {
    const { room, deps, tokens } = fullRoom(21);
    for (const seat of [0, 1, 2] as Seat[]) room.disconnect(seat);
    // Seat 3 alone keeps the match moving; the others are played for after the short deadline.
    const random = seededRandom(8);
    for (let i = 0; i < 400 && room.authoritativeState!.completedDeals === 0; i++) {
      const state = room.authoritativeState!.activeDeal;
      if (state.currentPlayer === 3 && state.phase !== "TRICK_SETTLED") {
        room.submit(3, botIntent(room.viewFor(3), random) as GameIntent);
      } else {
        deps.clock.t = Math.max(deps.clock.t, room.nextWakeAt()!);
        room.tick();
      }
    }
    expect(room.authoritativeState!.completedDeals).toBe(1);

    room.disconnect(3);
    expect(room.nextWakeAt()).toBeNull();
    deps.advance(10 * 60_000);
    const frozen = room.authoritativeState;
    expect(room.tick()).toBe(false);
    expect(room.authoritativeState).toBe(frozen);

    expect(room.resume(tokens[1])).toMatchObject({ ok: true, value: 1 });
    expect(room.nextWakeAt()).not.toBeNull();
  });

  it("rejects a wrong reconnect token", () => {
    const { room } = fullRoom();
    expect(room.resume("test-token-99999999")).toMatchObject({ ok: false, code: "BAD_TOKEN" });
    expect(room.resume("short")).toMatchObject({ ok: false, code: "BAD_TOKEN" });
  });
});

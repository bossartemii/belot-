import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { seededRandom } from "@belot/engine";
import { startGameServer, type GameServer } from "./server";
import type { ClientMessage, RoomView, ServerMessage } from "./protocol";
import { botIntent } from "./testkit";

let server: GameServer | null = null;
afterEach(async () => { await server?.close(); server = null; });

const fast = { turnMs: 5_000, disconnectedTurnMs: 50, settleMs: 0, waitingSeatGraceMs: 1_000 };

/** A minimal test client that records every message and can await a predicate. */
class Client {
  readonly messages: ServerMessage[] = [];
  private waiters: { test: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  readonly socket: WebSocket;
  view: RoomView | null = null;

  constructor(port: number, origin?: string) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
    this.socket.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as ServerMessage;
      this.messages.push(msg);
      if (msg.t === "state") this.view = msg.view;
      this.waiters = this.waiters.filter(w => (w.test(msg) ? (w.resolve(msg), false) : true));
      this.onMessage?.(msg);
    });
  }
  onMessage?: (m: ServerMessage) => void;
  open(): Promise<void> {
    return new Promise((resolve, reject) => { this.socket.once("open", () => resolve()); this.socket.once("error", reject); });
  }
  send(msg: ClientMessage | Record<string, unknown> | string): void {
    this.socket.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  next<T extends ServerMessage["t"]>(t: T, test: (m: Extract<ServerMessage, { t: T }>) => boolean = () => true, ms = 5_000) {
    return new Promise<Extract<ServerMessage, { t: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), ms);
      this.waiters.push({
        test: (m) => m.t === t && test(m as Extract<ServerMessage, { t: T }>),
        resolve: (m) => { clearTimeout(timer); resolve(m as Extract<ServerMessage, { t: T }>); }
      });
    });
  }
  /** Resolves with the latest view matching `test`, including one that already arrived. */
  async viewWhere(test: (v: RoomView) => boolean, ms = 5_000): Promise<RoomView> {
    if (this.view && test(this.view)) return this.view;
    return (await this.next("state", m => test(m.view), ms)).view;
  }
  close(): Promise<void> {
    return new Promise((resolve) => { this.socket.once("close", () => resolve()); this.socket.close(); });
  }
}

async function connect(port: number) {
  const c = new Client(port);
  await c.open();
  return c;
}

async function fillRoom(port: number) {
  const host = await connect(port);
  host.send({ t: "create", name: "Ana", target: 501 });
  const joined = await host.next("joined");
  const others: Client[] = [];
  const tokens = [joined.token];
  for (const name of ["Bogdan", "Cristi", "Dana"]) {
    const c = await connect(port);
    c.send({ t: "join", code: joined.code, name });
    tokens.push((await c.next("joined")).token);
    others.push(c);
  }
  const clients = [host, ...others];
  await Promise.all(clients.map(c => c.viewWhere(v => v.status === "PLAYING")));
  return { code: joined.code, clients, tokens };
}

describe("game server over WebSocket", () => {
  it("serves a health check and rejects malformed input without dropping the socket", async () => {
    server = await startGameServer({ room: fast });
    const res = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(await res.json()).toEqual({ ok: true, rooms: 0 });
    const c = await connect(server.port);
    c.send("{nope");
    expect((await c.next("error")).code).toBe("BAD_MESSAGE");
    c.send({ t: "play", cardId: "clubs-A" });
    expect((await c.next("error")).code).toBe("NOT_IN_ROOM");
    c.send({ t: "join", code: "ZZZZZZ", name: "x" });
    expect((await c.next("error")).code).toBe("ROOM_NOT_FOUND");
    c.send({ t: "ping" });
    await c.next("pong");
    await c.close();
  });

  it("creates a room, seats four players and sends each one only their own hand", async () => {
    server = await startGameServer({ room: fast });
    const { clients } = await fillRoom(server.port);
    const room = [...server.rooms.values()][0];
    const hands = room.authoritativeState!.activeDeal.hands;
    for (const c of clients) {
      const view = c.view!;
      expect(view.players.map(p => p?.name)).toEqual(["Ana", "Bogdan", "Cristi", "Dana"]);
      expect(view.match!.deal.ownHand).toEqual(hands[view.you]);
      const raw = JSON.stringify(c.messages);
      for (const other of [0, 1, 2, 3] as const) {
        if (other === view.you) continue;
        for (const card of hands[other]) expect(raw).not.toContain(`"${card.id}"`);
      }
    }
    await Promise.all(clients.map(c => c.close()));
  });

  it("rejects actions for another seat and illegal moves", async () => {
    server = await startGameServer({ room: fast });
    const { clients } = await fillRoom(server.port);
    const turn = clients[0].view!.match!.deal.currentPlayer;
    const notOnTurn = clients.find(c => c.view!.you !== turn)!;
    notOnTurn.send({ t: "bid", choice: "TAKE" });
    expect((await notOnTurn.next("error")).code).toBe("ILLEGAL_ACTION");
    const onTurn = clients.find(c => c.view!.you === turn)!;
    onTurn.send({ t: "play", cardId: onTurn.view!.match!.deal.ownHand[0].id });
    expect((await onTurn.next("error")).code).toBe("ILLEGAL_ACTION");
    await Promise.all(clients.map(c => c.close()));
  });

  it("plays a complete 501 match with four remote clients", async () => {
    server = await startGameServer({ room: fast, rateLimit: { burst: 1000, perSecond: 1000 } });
    const { clients } = await fillRoom(server.port);
    const random = seededRandom(31);
    const act = (c: Client) => {
      if (!c.view) return;
      const intent = botIntent(c.view, random);
      if (intent) c.send(intent);
    };
    for (const c of clients) c.onMessage = (m) => { if (m.t === "state") act(c); };
    clients.forEach(act);
    const finished = await clients[0].viewWhere(v => v.status === "FINISHED", 60_000);
    const match = finished.match!;
    expect(match.winner).not.toBeNull();
    expect(match.teamScores[match.winner!]).toBeGreaterThanOrEqual(501);
    expect(clients.flatMap(c => c.messages).filter(m => m.t === "error")).toEqual([]);
    await Promise.all(clients.map(c => c.close()));
  }, 60_000);

  it("restores a dropped player's seat and view from the token, and plays for them meanwhile", async () => {
    server = await startGameServer({ room: fast });
    const { code, clients, tokens } = await fillRoom(server.port);
    const turn = clients[0].view!.match!.deal.currentPlayer;
    const dropped = clients[turn];
    const watcher = clients[(turn + 1) % 4];
    await dropped.close();
    const seen = await watcher.viewWhere(v => v.players[turn]?.connected === false);
    expect(seen.players[turn]!.name).toBe(["Ana", "Bogdan", "Cristi", "Dana"][turn]);
    // The 50 ms disconnected deadline passes and the server bids PASS for the missing seat.
    await watcher.viewWhere(v => v.match!.deal.currentPlayer !== turn);

    const back = await connect(server.port);
    back.send({ t: "resume", code, token: tokens[turn] });
    expect(await back.next("joined")).toMatchObject({ seat: turn, code });
    const restored = await back.viewWhere(() => true);
    expect(restored.you).toBe(turn);
    expect(restored.players[turn]!.connected).toBe(true);

    const intruder = await connect(server.port);
    intruder.send({ t: "resume", code, token: "a".repeat(32) });
    expect((await intruder.next("error")).code).toBe("BAD_TOKEN");
    await Promise.all([back, intruder, ...clients.filter(c => c !== dropped)].map(c => c.close()));
  });

  it("lets waiting players choose seats and leave", async () => {
    server = await startGameServer({ room: fast });
    const a = await connect(server.port);
    a.send({ t: "create", name: "Ana", target: 1001 });
    const { code } = await a.next("joined");
    const b = await connect(server.port);
    b.send({ t: "join", code, name: "Bo", seat: 2 });
    expect((await b.next("joined")).seat).toBe(2);
    b.send({ t: "seat", seat: 1 });
    const moved = await a.next("state", m => m.view.players[1]?.name === "Bo");
    expect(moved.view.players[2]).toBeNull();
    b.send({ t: "leave" });
    await b.next("left");
    await a.next("state", m => m.view.players[1] === null);
    await Promise.all([a.close(), b.close()]);
  });

  it("rate-limits floods and refuses disallowed origins", async () => {
    server = await startGameServer({ room: fast, rateLimit: { burst: 3, perSecond: 0.001 }, allowedOrigins: ["https://belot.example"] });
    const ok = new Client(server.port, "https://belot.example");
    await ok.open();
    for (let i = 0; i < 4; i++) ok.send({ t: "ping" });
    expect((await ok.next("error")).code).toBe("RATE_LIMITED");
    await ok.close();
    const evil = new Client(server.port, "https://evil.example");
    await expect(evil.open()).rejects.toThrow();
  });
});

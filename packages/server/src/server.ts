import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { Seat } from "@belot/engine";
import type { MatchTarget } from "@belot/engine/match";
import { parseClientMessage, type ErrorCode, type ServerMessage } from "./protocol";
import { cryptoDeps, roomCode, type RoomDeps } from "./randomness";
import { DEFAULT_ROOM_CONFIG, Room, type RoomConfig } from "./room";

export type ServerOptions = Readonly<{
  port?: number;
  host?: string;
  room?: Partial<RoomConfig>;
  deps?: RoomDeps;
  maxRooms?: number;
  /** Rooms with nobody connected are removed after this long. */
  idleRoomMs?: number;
  /** Allowed browser origins; empty means any (development only). */
  allowedOrigins?: readonly string[];
  /** Token bucket per connection. */
  rateLimit?: Readonly<{ burst: number; perSecond: number }>;
}>;

type Session = { socket: WebSocket; room: Room | null; seat: Seat | null; tokens: number; refilledAt: number };

export type GameServer = Readonly<{
  port: number;
  rooms: ReadonlyMap<string, Room>;
  close: () => Promise<void>;
}>;

const MAX_MESSAGE_BYTES = 4096;

/** Starts the authoritative HTTP + WebSocket game server. */
export async function startGameServer(options: ServerOptions = {}): Promise<GameServer> {
  const deps = options.deps ?? cryptoDeps;
  const config: RoomConfig = { ...DEFAULT_ROOM_CONFIG, ...options.room };
  const maxRooms = options.maxRooms ?? 1000;
  const idleRoomMs = options.idleRoomMs ?? 30 * 60_000;
  const limit = options.rateLimit ?? { burst: 30, perSecond: 10 };
  const rooms = new Map<string, Room>();
  const sessions = new Set<Session>();
  const timers = new Map<string, NodeJS.Timeout>();

  const http: Server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({
    server: http,
    path: "/ws",
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      !options.allowedOrigins?.length || options.allowedOrigins.includes(req.headers.origin ?? "")
  });

  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const error = (s: Session, code: ErrorCode, message: string) => send(s.socket, { t: "error", code, message });

  const broadcast = (room: Room) => {
    for (const s of sessions) if (s.room === room && s.seat !== null) send(s.socket, { t: "state", view: room.viewFor(s.seat) });
  };

  const schedule = (room: Room) => {
    clearTimeout(timers.get(room.code));
    timers.delete(room.code);
    const wake = room.nextWakeAt();
    if (wake === null) return;
    const timer = setTimeout(() => {
      timers.delete(room.code);
      if (rooms.get(room.code) !== room) return;
      if (room.tick()) broadcast(room);
      schedule(room);
    }, Math.max(0, wake - deps.now()));
    timer.unref();
    timers.set(room.code, timer);
  };

  const changed = (room: Room) => {
    broadcast(room);
    schedule(room);
  };

  const detach = (s: Session) => {
    const { room, seat } = s;
    s.room = null;
    s.seat = null;
    if (!room || seat === null) return;
    // Another socket may already hold this seat after a resume.
    const stillHeld = [...sessions].some(o => o !== s && o.room === room && o.seat === seat);
    if (!stillHeld) room.disconnect(seat);
    changed(room);
  };

  const attach = (s: Session, room: Room, seat: Seat) => {
    // One live socket per seat: a resume replaces the older connection.
    for (const other of sessions) {
      if (other !== s && other.room === room && other.seat === seat) {
        other.room = null;
        other.seat = null;
        other.socket.close(4000, "Seat resumed elsewhere");
      }
    }
    s.room = room;
    s.seat = seat;
  };

  const sweep = setInterval(() => {
    const now = deps.now();
    for (const [code, room] of rooms) {
      if (room.connectedCount === 0 && now - room.lastActivity > idleRoomMs) {
        clearTimeout(timers.get(code));
        timers.delete(code);
        rooms.delete(code);
      }
    }
  }, Math.min(idleRoomMs, 60_000));
  sweep.unref();

  const allow = (s: Session): boolean => {
    const now = Date.now();
    s.tokens = Math.min(limit.burst, s.tokens + ((now - s.refilledAt) / 1000) * limit.perSecond);
    s.refilledAt = now;
    if (s.tokens < 1) return false;
    s.tokens -= 1;
    return true;
  };

  wss.on("connection", (socket) => {
    const s: Session = { socket, room: null, seat: null, tokens: limit.burst, refilledAt: Date.now() };
    sessions.add(s);

    socket.on("message", (data, isBinary) => {
      if (!allow(s)) return error(s, "RATE_LIMITED", "Too many messages");
      const msg = isBinary ? null : parseClientMessage(data.toString());
      if (!msg) return error(s, "BAD_MESSAGE", "Malformed or unknown message");

      switch (msg.t) {
        case "ping":
          return send(socket, { t: "pong" });

        case "create": {
          if (s.room) return error(s, "ALREADY_IN_ROOM", "Leave the current room first");
          if (rooms.size >= maxRooms) return error(s, "SERVER_FULL", "Too many open rooms");
          let code = roomCode(deps.randomInt);
          for (let i = 0; rooms.has(code) && i < 20; i++) code = roomCode(deps.randomInt);
          if (rooms.has(code)) return error(s, "SERVER_FULL", "Could not allocate a room code");
          const room = new Room(code, msg.target as MatchTarget, deps, config);
          rooms.set(code, room);
          const joined = room.join(msg.name);
          if (!joined.ok) return error(s, joined.code, joined.message);
          attach(s, room, joined.value.seat);
          send(socket, { t: "joined", code, seat: joined.value.seat, token: joined.value.token });
          return changed(room);
        }

        case "join": {
          if (s.room) return error(s, "ALREADY_IN_ROOM", "Leave the current room first");
          const room = rooms.get(msg.code);
          if (!room) return error(s, "ROOM_NOT_FOUND", "No room with that code");
          const joined = room.join(msg.name, msg.seat);
          if (!joined.ok) return error(s, joined.code, joined.message);
          attach(s, room, joined.value.seat);
          send(socket, { t: "joined", code: room.code, seat: joined.value.seat, token: joined.value.token });
          return changed(room);
        }

        case "resume": {
          if (s.room) return error(s, "ALREADY_IN_ROOM", "Leave the current room first");
          const room = rooms.get(msg.code);
          if (!room) return error(s, "ROOM_NOT_FOUND", "No room with that code");
          const seat = room.resume(msg.token);
          if (!seat.ok) return error(s, seat.code, seat.message);
          attach(s, room, seat.value);
          send(socket, { t: "joined", code: room.code, seat: seat.value, token: msg.token });
          return changed(room);
        }

        case "leave": {
          if (!s.room || s.seat === null) return error(s, "NOT_IN_ROOM", "Not in a room");
          const room = s.room;
          room.leave(s.seat);
          s.room = null;
          s.seat = null;
          send(socket, { t: "left" });
          return changed(room);
        }

        case "seat": {
          if (!s.room || s.seat === null) return error(s, "NOT_IN_ROOM", "Not in a room");
          const moved = s.room.changeSeat(s.seat, msg.seat);
          if (!moved.ok) return error(s, moved.code, moved.message);
          s.seat = moved.value;
          return changed(s.room);
        }

        case "bid":
        case "declare":
        case "play": {
          if (!s.room || s.seat === null) return error(s, "NOT_IN_ROOM", "Not in a room");
          const result = s.room.submit(s.seat, msg);
          if (!result.ok) return error(s, result.code, result.message);
          return changed(s.room);
        }
      }
    });

    socket.on("close", () => {
      sessions.delete(s);
      detach(s);
    });
    socket.on("error", () => socket.terminate());
  });

  await new Promise<void>((resolve) => http.listen(options.port ?? 0, options.host ?? "0.0.0.0", resolve));

  return {
    port: (http.address() as AddressInfo).port,
    rooms,
    close: async () => {
      clearInterval(sweep);
      for (const t of timers.values()) clearTimeout(t);
      for (const s of sessions) s.socket.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  };
}

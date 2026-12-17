import type { ClientMessage, ErrorCode, RoomView, ServerMessage } from "@belot/server/protocol";

export type Session = { code: string; token: string };
export type ClientEvents = {
  view: (view: RoomView) => void;
  joined: (session: Session) => void;
  left: () => void;
  error: (code: ErrorCode, message: string) => void;
  connection: (open: boolean) => void;
};

const STORAGE_KEY = "belot.session";

export function defaultServerUrl(): string {
  const configured = import.meta.env.PUBLIC_GAME_SERVER_URL as string | undefined;
  if (configured) return configured;
  const secure = location.protocol === "https:";
  return `${secure ? "wss" : "ws"}://${location.hostname}:8787/ws`;
}

export function savedSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const s = raw ? JSON.parse(raw) : null;
    return s && typeof s.code === "string" && typeof s.token === "string" ? s : null;
  } catch {
    return null;
  }
}

/**
 * Thin socket wrapper. Holds no game logic: it sends intents and renders whatever
 * view the server returns. Reconnects with backoff and resumes the saved seat.
 */
export class GameClient {
  private socket: WebSocket | null = null;
  private retry = 0;
  private closed = false;
  private session: Session | null = savedSession();

  constructor(private readonly url: string, private readonly on: ClientEvents) {}

  connect(): void {
    this.closed = false;
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.retry = 0;
      this.on.connection(true);
      if (this.session) this.send({ t: "resume", ...this.session });
    };
    socket.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as ServerMessage;
      switch (msg.t) {
        case "state": return this.on.view(msg.view);
        case "joined":
          this.session = { code: msg.code, token: msg.token };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.session));
          return this.on.joined(this.session);
        case "left":
          this.forget();
          return this.on.left();
        case "error":
          if (msg.code === "BAD_TOKEN" || msg.code === "ROOM_NOT_FOUND") this.forget();
          return this.on.error(msg.code, msg.message);
      }
    };
    socket.onclose = () => {
      this.on.connection(false);
      if (this.closed) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  disconnect(): void {
    this.closed = true;
    this.socket?.close();
  }

  private forget(): void {
    this.session = null;
    localStorage.removeItem(STORAGE_KEY);
  }
}

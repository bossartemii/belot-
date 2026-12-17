# Architecture

```text
SvelteKit web client (apps/web)
  ├─ /play: lobby, seats, bidding, announcements, card play
  ├─ $lib/gameClient — WebSocket, reconnect with backoff, seat resume
  └─ renders only the per-seat view sent by the server
          │ WS(S)  /ws   JSON messages (packages/server/src/protocol.ts)
          ▼
Authoritative Node.js game server (packages/server)
  ├─ protocol  — strict parsing of every client message
  ├─ Room      — seats, tokens, timers, auto-play; pure apart from injected clock/randomness
  ├─ server    — HTTP /health + WebSocket, rate limit, origin allow-list, idle-room sweep
  └─ @belot/engine — pure deterministic rules (reduceMatch / getPlayerView)
          │
          ▼
PostgreSQL persistence (Phase 4; rooms are in memory today)
```

## Invariants

1. The server owns the deck, shuffle, hands, turn order and score.
2. A client submits an intent (`bid`, `declare`, `play`), never a state. The acting seat comes from the connection, never from the message.
3. The server validates the intent with the engine before applying it; a rejected intent changes nothing.
4. Each client receives only `getPlayerView` for its own seat: no other hand, no stock, no undeclared announcements, no seed.
5. Every rule is deterministic and testable. Randomness and time are injected at the boundary (`RoomDeps`).
6. Online decks are shuffled with `node:crypto` and passed to the engine. The 32-bit test seed is never used for real hands, because it could be brute-forced from a player's own cards.
7. A reconnect restores the seat from a secret token and returns only that seat's view. Reconnecting never resets the turn timer.

## Protocol

Client → server: `create {name, target}`, `join {code, name, seat?}`, `resume {code, token}`, `seat {seat}`, `leave`, `bid {choice}`, `declare {announcements}`, `play {cardId}`, `ping`.

Server → client: `joined {code, seat, token}`, `state {view}`, `left`, `error {code, message}`, `pong`.

## Timers and abandoned players

| Situation | Behaviour |
|---|---|
| Player on turn, connected | 30 s, then the server acts for them |
| Player on turn, disconnected | 8 s (never longer than the deadline already running) |
| Completed trick | shown for 1.2 s, then captured by the server |
| Waiting room, player disconnected | seat freed after 60 s |
| Nobody connected during a match | match paused; room removed after 30 min idle |

The default move is: pass in the auction, declare nothing, play the first legal card.

## Dependency policy

Keep the engine framework-independent. `boardgame.io` was evaluated and not adopted: its last release is from November 2022, it pulls in Svelte 3, Koa and socket.io, and it would duplicate the turn order and action validation already in the engine. The server uses only `ws`. Third-party assets and dependencies are tracked in `THIRD_PARTY_NOTICES.md`.

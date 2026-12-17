# Belot

Open-source, mobile-first Bridge-Belot platform. This repository starts with a deterministic TypeScript rules core and a Svelte web client. Multiplayer transport and the complete auction/declaration rules are deliberately staged behind tests rather than guessed.

## Current MVP scope

- 32-card deck (7–A, four suits), deterministic shuffle/deal when a seed is supplied; provably-fair commit/reveal shuffle and dealer cut.
- Four seats, two partnerships (0+2 vs 1+3); 3+2 deal, up-card, two-round trump auction, null deal and dealer rotation.
- Legal-play checks: follow suit, cut, partner exception on plain leads, mandatory overtrump on trump leads.
- Announcements (Terț, Cincizeci, O sută, Careu) with dominance resolution, second-trick reveal and sanitized per-player views.
- Belot/Rebelot, Fait / Chute / Atârnat with carried buffer, offensive and defensive Capot.
- 501/1001 match wrapper.
- Seeded full-game replays and property tests over hundreds of random deals; CI runs typecheck, tests and build.
- Authoritative WebSocket game server: private rooms with 6-character codes, seat choice and partnerships, per-seat views, server-side validation, crypto shuffle, turn timers, auto-play for absent players, reconnect by token, rate limiting.
- Minimal `/play` web client to create/join a room and play.

**Not yet implemented:** polished card table UI and animations, rematch, chat, bots, persistent accounts and storage. See `docs/ROADMAP.md` (Phase 2 onward). The canonical Moldovan / Eastern European Bridge-Belot rules profile is documented in `belot.md`.

## Requirements

- Node.js 20.19+ (or 22+)
- pnpm 9+

## Run

```bash
corepack enable
pnpm install
pnpm server        # game server on :8787 (ws path /ws)
pnpm --filter @belot/web dev --host 0.0.0.0
```

Open `http://localhost:5173/play` in four browser windows. Configuration:

- `PORT` — game server port (default 8787).
- `ALLOWED_ORIGINS` — comma-separated browser origins allowed to connect (empty = any; set it in production).
- `PUBLIC_GAME_SERVER_URL` — WebSocket URL used by the web client (default `ws(s)://<host>:8787/ws`).

## Verify

```bash
pnpm typecheck
pnpm test
pnpm build
```

## Workspace

- `apps/web` — SvelteKit client shell.
- `packages/engine` — pure TypeScript rules domain; no UI or network dependencies.
- `packages/server` — authoritative WebSocket game server.
- `belot.md` — authoritative Moldovan / Eastern European Bridge-Belot rules profile.
- `docs/ROADMAP.md` — staged delivery plan.
- `docs/ARCHITECTURE.md` — trust boundaries and multiplayer design.

## Licensing

The project code is MIT. Third-party engines, card artwork, fonts and audio are **not bundled** in this starter. Before adopting any dependency or asset, verify its upstream repository, exact license, attribution obligations, redistribution terms and maintenance status. “Free to use” is not the same as public domain.

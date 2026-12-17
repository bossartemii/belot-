<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { legalCards, SUITS, type Card, type Seat, type Suit } from "@belot/engine";
  import type { AnnouncementType } from "@belot/engine/deal";
  import type { RoomView } from "@belot/server/protocol";
  import { defaultServerUrl, GameClient } from "$lib/gameClient";

  const SEAT_NAMES = ["Nord", "Est", "Sud", "Ovest"];
  const SUIT_SYMBOL: Record<Suit, string> = { clubs: "♣", diamonds: "♦", hearts: "♥", spades: "♠" };
  const ANNOUNCEMENTS: AnnouncementType[] = ["TERT", "CINCIZECI", "O_SUTA", "CAREU"];

  let view = $state<RoomView | null>(null);
  let online = $state(false);
  let message = $state("");
  let name = $state("");
  let code = $state("");
  let target = $state<501 | 1001>(501);
  let chosen = $state<AnnouncementType[]>([]);
  let now = $state(Date.now());
  let client: GameClient | null = null;
  let unconfigured = $state(false);
  let clock: ReturnType<typeof setInterval> | undefined;

  onMount(() => {
    const url = defaultServerUrl();
    if (!url) { unconfigured = true; return; }
    client = new GameClient(url, {
      view: (v) => { view = v; message = ""; now = Date.now(); },
      joined: () => { message = ""; },
      left: () => { view = null; },
      error: (_code, text) => { message = text; },
      connection: (open) => { online = open; }
    });
    client.connect();
    clock = setInterval(() => (now = Date.now()), 500);
  });
  onDestroy(() => { client?.disconnect(); clearInterval(clock); });

  const deal = $derived(view?.match?.deal ?? null);
  const myTurn = $derived(!!deal && view?.status === "PLAYING" && deal.currentPlayer === view.you);
  const mustDeclare = $derived(!!deal && myTurn && deal.phase === "TRICK_PLAY" && deal.completedTricksCount === 0
    && !deal.declarationPlayers.includes(view!.you));
  const playable = $derived(new Set(
    deal && myTurn && deal.phase === "TRICK_PLAY" && !mustDeclare && deal.trumpSuit
      ? legalCards(deal.ownHand, deal.currentTrick, deal.trumpSuit).map(c => c.id) : []
  ));
  const secondsLeft = $derived(view?.match?.turnDeadline ? Math.max(0, Math.ceil((view.match.turnDeadline - now) / 1000)) : null);
  const label = (c: Card) => `${c.rank}${SUIT_SYMBOL[c.suit]}`;
  const red = (c: Card) => c.suit === "hearts" || c.suit === "diamonds";
  const seatName = (s: Seat) => view?.players[s]?.name ?? SEAT_NAMES[s];
  const toggle = (a: AnnouncementType) => { chosen = chosen.includes(a) ? chosen.filter(x => x !== a) : [...chosen, a]; };
</script>

<svelte:head><title>Belot — Gioca</title></svelte:head>

<main>
  <header>
    <a href="/">BELOT</a>
    {#if !unconfigured}<span class:off={!online}>{online ? "● online" : "● offline — riconnessione…"}</span>{/if}
  </header>

  {#if message}<p class="error" role="alert">{message}</p>{/if}

  {#if unconfigured}
    <section class="notice">
      <h2>Server di gioco non ancora attivo</h2>
      <p>Il sito è online, ma il server delle partite non è ancora stato pubblicato. Torna presto.</p>
    </section>
  {:else if !view}
    <section class="lobby">
      <label>Nome <input bind:value={name} maxlength="20" autocomplete="nickname" /></label>
      <div class="row">
        <select bind:value={target} aria-label="Punteggio obiettivo">
          <option value={501}>501 punti</option>
          <option value={1001}>1001 punti</option>
        </select>
        <button disabled={!online || !name.trim()} onclick={() => client?.send({ t: "create", name, target })}>Crea stanza</button>
      </div>
      <div class="row">
        <input bind:value={code} maxlength="6" placeholder="CODICE" aria-label="Codice stanza" />
        <button disabled={!online || !name.trim() || code.trim().length !== 6}
          onclick={() => client?.send({ t: "join", code: code.trim().toUpperCase(), name })}>Entra</button>
      </div>
    </section>
  {:else}
    <section class="room">
      <p>Stanza <strong class="code">{view.code}</strong> · obiettivo {view.target} · tu sei <strong>{SEAT_NAMES[view.you]}</strong></p>

      {#if view.status === "WAITING"}
        <p>Condividi il codice. Squadre: Nord + Sud contro Est + Ovest. La partita parte con quattro giocatori.</p>
        <ol class="seats">
          {#each [0, 1, 2, 3] as const as s}
            <li>
              <span>{SEAT_NAMES[s]}</span>
              {#if view.players[s]}<b>{view.players[s]!.name}</b>{#if !view.players[s]!.connected}<em> (disconnesso)</em>{/if}
              {:else}<button onclick={() => client?.send({ t: "seat", seat: s })}>Siediti qui</button>{/if}
            </li>
          {/each}
        </ol>
        <button class="ghost" onclick={() => client?.send({ t: "leave" })}>Esci</button>
      {:else if view.match && deal}
        <div class="score">
          <span>Nord-Sud <b>{view.match.teamScores[0]}</b></span>
          <span>Est-Ovest <b>{view.match.teamScores[1]}</b></span>
          {#if view.match.suspendedPoints}<span>appesi {view.match.suspendedPoints}</span>{/if}
        </div>
        {#if view.match.lastRound}
          <p class="muted">Ultima smazzata: {view.match.lastRound.outcome}{view.match.lastRound.isCapot ? " · Capot" : ""} —
            NS +{view.match.lastRound.pointsAwardedToTeam0}, EO +{view.match.lastRound.pointsAwardedToTeam1}</p>
        {/if}

        {#if view.status === "FINISHED"}
          <h2>Vince {view.match.winner === 0 ? "Nord-Sud" : "Est-Ovest"}</h2>
          <button class="ghost" onclick={() => client?.send({ t: "leave" })}>Torna alla lobby</button>
        {:else}
          <ul class="players">
            {#each [0, 1, 2, 3] as const as s}
              <li class:turn={deal.currentPlayer === s}>
                {seatName(s)}{s === view.match.dealer ? " (mazziere)" : ""}{view.players[s]?.connected ? "" : " · offline"}
                · {deal.handSizes[s]} carte
              </li>
            {/each}
          </ul>
          <p>
            {#if deal.trumpSuit}Atout <b>{SUIT_SYMBOL[deal.trumpSuit]}</b>{:else if deal.upCard}Carta d'invito <b class:red={red(deal.upCard)}>{label(deal.upCard)}</b>{/if}
            {#if secondsLeft !== null} · turno di {seatName(deal.currentPlayer)} ({secondsLeft}s){/if}
          </p>

          <div class="trick" aria-label="Presa corrente">
            {#each deal.currentTrick as p}<span class="card" class:red={red(p.card)}>{label(p.card)}<small>{seatName(p.seat)}</small></span>{/each}
          </div>

          {#if deal.announcementsRevealed && deal.revealedAnnouncements.length}
            <p class="muted">Annunci validi: {deal.revealedAnnouncements.map(a => `${a.type} ${seatName(a.player)} (${a.points})`).join(", ")}</p>
          {/if}

          {#if myTurn && deal.phase === "BIDDING_ROUND_1"}
            <div class="row"><button onclick={() => client?.send({ t: "bid", choice: "TAKE" })}>Prendo</button>
              <button class="ghost" onclick={() => client?.send({ t: "bid", choice: "PASS" })}>Passo</button></div>
          {:else if myTurn && deal.phase === "BIDDING_ROUND_2"}
            <div class="row">
              {#each SUITS.filter(s => s !== deal.upCard?.suit) as suit}
                <button onclick={() => client?.send({ t: "bid", choice: { suit } })}>{SUIT_SYMBOL[suit]}</button>
              {/each}
              <button class="ghost" onclick={() => client?.send({ t: "bid", choice: "PASS" })}>Passo</button>
            </div>
          {:else if mustDeclare}
            <div class="row">
              {#each ANNOUNCEMENTS as a}<label><input type="checkbox" checked={chosen.includes(a)} onchange={() => toggle(a)} /> {a}</label>{/each}
              <button onclick={() => { client?.send({ t: "declare", announcements: chosen }); chosen = []; }}>Dichiara</button>
            </div>
          {/if}

          <div class="hand" aria-label="La tua mano">
            {#each deal.ownHand as c (c.id)}
              <button class="card" class:red={red(c)} disabled={!playable.has(c.id)}
                onclick={() => client?.send({ t: "play", cardId: c.id })}>{label(c)}</button>
            {/each}
          </div>
        {/if}
      {/if}
    </section>
  {/if}
</main>

<style>
  :global(body){margin:0;background:#0b1713;color:#f2f0e8;font-family:Inter,ui-sans-serif,system-ui,sans-serif}
  main{max-width:760px;margin:auto;padding:20px}
  header{display:flex;justify-content:space-between;border-bottom:1px solid #ffffff20;padding-bottom:12px;margin-bottom:16px}
  header a{color:#d7b66d;font-weight:900;letter-spacing:.18em;text-decoration:none}
  header span{color:#7fd19b;font-size:12px} header .off{color:#e08a7a}
  .notice{background:#13241d;padding:18px;border-radius:8px} .notice h2{margin:0 0 8px;color:#d7b66d;font-size:18px}
  .error{background:#5a1f1a;padding:10px;border-radius:6px}
  .lobby{display:grid;gap:14px;max-width:360px}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0}
  input,select{background:#13241d;color:inherit;border:1px solid #ffffff30;border-radius:4px;padding:10px;font:inherit}
  label{display:grid;gap:6px} .row label{display:flex;gap:4px}
  button{background:#d7b66d;color:#142019;border:0;border-radius:4px;padding:10px 14px;font-weight:800;cursor:pointer}
  button:disabled{opacity:.35;cursor:not-allowed} button.ghost{background:transparent;color:#d7b66d;border:1px solid #d7b66d}
  .code{font-size:20px;letter-spacing:.2em;color:#d7b66d}
  .seats,.players{list-style:none;padding:0;display:grid;gap:6px}
  .seats li,.players li{background:#13241d;padding:10px;border-radius:6px;display:flex;gap:10px;align-items:center}
  .players .turn{outline:2px solid #d7b66d}
  .score{display:flex;gap:18px;font-size:14px} .muted{color:#9fb0a5;font-size:13px}
  .trick,.hand{display:flex;gap:8px;flex-wrap:wrap;min-height:64px;margin:12px 0}
  .card{background:#f6f2e7;color:#17231c;border-radius:6px;padding:12px 10px;min-width:46px;font-weight:900;font-size:18px;display:grid;justify-items:center}
  .card small{font-size:9px;font-weight:600} .red{color:#b53b37}
</style>

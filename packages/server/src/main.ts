import { startGameServer } from "./server";

const port = Number(process.env.PORT ?? 8787);
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map(o => o.trim()).filter(Boolean);

const server = await startGameServer({ port, allowedOrigins });
console.log(`Belot game server listening on :${server.port} (ws path /ws)`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => { void server.close().then(() => process.exit(0)); });
}

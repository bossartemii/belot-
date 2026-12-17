import { describe, expect, it } from "vitest";
import { parseClientMessage, sanitizeName } from "./protocol";

const parse = (value: unknown) => parseClientMessage(JSON.stringify(value));

describe("client message validation", () => {
  it("accepts every well-formed message", () => {
    expect(parse({ t: "create", name: "Ana", target: 501 })).toEqual({ t: "create", name: "Ana", target: 501 });
    expect(parse({ t: "join", code: "abc234", name: "Bo", seat: 2 })).toEqual({ t: "join", code: "ABC234", name: "Bo", seat: 2 });
    expect(parse({ t: "resume", code: "ABC234", token: "x".repeat(32) })).toMatchObject({ t: "resume" });
    expect(parse({ t: "bid", choice: "TAKE" })).toEqual({ t: "bid", choice: "TAKE" });
    expect(parse({ t: "bid", choice: { suit: "hearts" } })).toEqual({ t: "bid", choice: { suit: "hearts" } });
    expect(parse({ t: "declare", announcements: ["TERT", "CAREU"] })).toEqual({ t: "declare", announcements: ["TERT", "CAREU"] });
    expect(parse({ t: "play", cardId: "spades-10" })).toEqual({ t: "play", cardId: "spades-10" });
  });

  it("rejects malformed, unknown or smuggled fields", () => {
    for (const bad of [
      "not json", "[]", "null",
      JSON.stringify({ t: "create", name: "Ana", target: 500 }),
      JSON.stringify({ t: "create", name: "   ", target: 501 }),
      JSON.stringify({ t: "join", code: "ABC23O", name: "x" }),        // O is not in the alphabet
      JSON.stringify({ t: "join", code: "ABC234", name: "x", seat: 4 }),
      JSON.stringify({ t: "resume", code: "ABC234", token: "short" }),
      JSON.stringify({ t: "bid", choice: "DOUBLE" }),
      JSON.stringify({ t: "bid", choice: { suit: "stars" } }),
      JSON.stringify({ t: "bid", choice: { suit: "hearts", player: 2 } }),
      JSON.stringify({ t: "declare", announcements: ["BELOT"] }),
      JSON.stringify({ t: "play", cardId: "spades-1" }),
      JSON.stringify({ t: "play", cardId: "spades-10-x" }),
      JSON.stringify({ t: "state", view: {} })
    ]) {
      expect(parseClientMessage(bad)).toBeNull();
    }
  });

  it("never lets a client choose who acts: seat fields on game intents are dropped", () => {
    expect(parse({ t: "play", cardId: "clubs-A", player: 3 })).toEqual({ t: "play", cardId: "clubs-A" });
  });

  it("sanitizes display names", () => {
    expect(sanitizeName("  Ana\u0000\u202E  Maria  ")).toBe("Ana Maria");
    expect(sanitizeName("x".repeat(50))).toHaveLength(20);
    expect(sanitizeName("\u0007")).toBeNull();
    expect(sanitizeName(42)).toBeNull();
  });
});

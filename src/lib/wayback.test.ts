import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeHtmlEntities,
  extractChannel,
  extractTitle,
  isGenericTitle,
  isVideoId,
  parseCdxSnapshots,
  parseRetryAfter,
  readCapped,
} from "./wayback";

const ID = "dQw4w9WgXcQ";

describe("isVideoId", () => {
  it.each([
    [ID, true],
    ["_-_-_-_-_-_", true],
    ["", false],
    ["short", false],
    [`${ID}x`, false],
    [`${ID}\n`, false],
    ["dQw4w9WgX&Q", false],
  ])("%j: %s", (id, expected) => {
    expect(isVideoId(id)).toBe(expected);
  });
});

describe("parseRetryAfter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["120", 120],
    ["0", 1],
    ["Tue, 22 Dec 2026 12:01:30 GMT", 90],
    ["Tue, 22 Dec 2026 11:00:00 GMT", 1],
    ["soon", undefined],
    [null, undefined],
  ])("%j: %s", (header, expected) => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:00Z") });
    expect(parseRetryAfter(header)).toBe(expected);
  });
});

describe("parseCdxSnapshots", () => {
  const header = ["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"];
  const row = (timestamp: string, original: string, length = "") => [
    "k",
    timestamp,
    original,
    "",
    "200",
    "",
    length,
  ];

  it("prefers large captures, then new ones, with unreliable recent ones last", () => {
    const url = `https://www.youtube.com/watch?v=${ID}`;
    const captures = [
      row("20250101000000", url, "9000"),
      row("20260709091300", url, "285356"),
      row("20260809091300", url, "285356"),
      row("20261110021442", url, "323089"),
    ];
    expect(parseCdxSnapshots([header, ...captures], ID).map((s) => s.timestamp)).toEqual([
      "20260809091300",
      "20260709091300",
      "20250101000000",
      "20261110021442",
    ]);
  });

  it("drops videos whose ID differs only by case", () => {
    const old = `http://www.youtube.com:80/watch%3Fv%3D${ID}`;
    const recent = `https://www.youtube.com/watch?list=PL1&v=${ID}`;
    expect(
      parseCdxSnapshots(
        [
          header,
          row("20061208083125", old),
          row("20200101000000", recent),
          row("20210101000000", `https://www.youtube.com/watch?v=${ID.toLowerCase()}`),
          row("bad", recent),
        ],
        ID
      )
    ).toEqual([
      { timestamp: "20200101000000", originalUrl: recent, length: 0 },
      { timestamp: "20061208083125", originalUrl: old, length: 0 },
    ]);
  });

  it("accepts an empty index and rejects anything that is not one", () => {
    expect(parseCdxSnapshots([], ID)).toEqual([]);
    expect(() => parseCdxSnapshots({ error: "x" }, ID)).toThrow();
  });
});

describe("decodeHtmlEntities", () => {
  it.each([
    ["Rock &amp; Roll", "Rock & Roll"],
    ["Don&#39;t &#x27;stop&#X27;", "Don't 'stop'"],
    ["&quot;Hi&quot; &lt;3 &gt;", '"Hi" <3 >'],
    ["&#128512;", "😀"],
    ["&amp;lt;", "&lt;"],
    ["&unknown; &#x110000; AT&T", "&unknown; &#x110000; AT&T"],
  ])("%j", (text, expected) => {
    expect(decodeHtmlEntities(text)).toBe(expected);
  });
});

describe("extractTitle", () => {
  it.each([
    ['<meta property="og:title" content="A &amp; B - Song">', "A & B - Song"],
    ["<meta content='It&#39;s > \"this\"' property='og:title'/>", 'It\'s > "this"'],
    ['<meta name="title" content="Song - YouTube">', "Song"],
    ["<title>Song - youtube</title>", "Song"],
    ["<title>\n\tYouTube\n\t\t- Rick Astley - Song\n</title>", "Rick Astley - Song"],
    ["<title>‪Song‬‏ - YouTube</title>", "Song"],
    ['<meta name="title" content="Meatthezoo"><title>YouTube - Me at the zoo</title>', "Me at the zoo"],
    ['<meta property="og:title" content="YouTube"><title>Song - YouTube</title>', "Song"],
  ])("reads %j", (html, expected) => {
    expect(extractTitle(html)).toBe(expected);
  });

  it.each([
    "",
    "YouTube",
    "- YouTube",
    " - YouTube",
    "YouTube - Broadcast Yourself.",
    "Deleted video - YouTube",
    "Private video",
    "Unavailable video",
    "VIDEO UNAVAILABLE",
    "Sign in - Google Accounts",
    "Before you continue to YouTube",
    "Wayback Machine",
  ])("rejects the generic title %j", (title) => {
    expect(extractTitle(`<title>${title}</title>`)).toBeNull();
  });

  it("returns null without a title", () => {
    expect(extractTitle("<html><meta property='og:title'")).toBeNull();
    expect(isGenericTitle("Song")).toBe(false);
  });
});

describe("extractChannel", () => {
  it.each([
    ['<link content="Rick &amp; Co" itemprop="name">', "Rick & Co"],
    ['{"ownerChannelName":"Rick \\"R\\" \\u0041","author":"No"}', 'Rick "R" A'],
    ['{"author": "Rick"}', "Rick"],
    ["<html></html>", null],
  ])("reads %j", (html, expected) => {
    expect(extractChannel(html)).toBe(expected);
  });
});

describe("readCapped", () => {
  it("stops at the limit and cancels the rest of the stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new TextEncoder().encode("x".repeat(100))),
      cancel: () => {
        cancelled = true;
      },
    });
    expect(await readCapped(new Response(stream), 250)).toHaveLength(250);
    expect(cancelled).toBe(true);
  });

  it("reads short and empty bodies whole", async () => {
    expect(await readCapped(new Response("héllo"), 100)).toBe("héllo");
    expect(await readCapped(new Response(null), 100)).toBe("");
  });
});

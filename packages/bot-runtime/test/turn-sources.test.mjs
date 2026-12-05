import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BOT_TURN_SOURCE_LABEL_LIMIT, BOT_TURN_SOURCE_LIMIT, BOT_TURN_SOURCE_URL_LIMIT, isBotConnectorHints, isBotTurnSources,
} from "@dsh-mobile/protocol";
import { createBotTurnSourceCollector } from "../lib/engine/turn-sources.js";

const web = (title, url) => ({ title, url, snippet: "private excerpt" });
const search = (...results) => ({ results, truncated: false, bytes: 500 });
const read = (title, url) => ({ title, url, text: "private content", truncated: false });
const connector = (...items) => ({ status: "ok", items, truncated: false });
const unavailable = { status: "unavailable", items: [], truncated: false };

function source(kind, label, url) {
  return url === undefined ? { kind, label } : { kind, label, url };
}

test("projects only labels and permitted locations from built-in tool results", () => {
  const collector = createBotTurnSourceCollector(["notes.pdf", "notes.pdf"]);
  collector.addToolResult("bot_web_search", {
    ...search(web("Public source", "https://example.com/article?utm_source=tracking#heading")),
    query: "private query",
  });
  collector.addToolResult("bot_read_public_url", read("Same article", "https://example.com/article?utm_campaign=tracking"));
  collector.addToolResult("bot_read_public_url", read("Another article", "http://example.com/page"));
  collector.addToolResult("bot_github_cli", {
    status: "ok", exitCode: 0, stdout: "", stderr: "", truncated: false,
    urls: ["https://github.com/org/repo/issues/42"],
  });
  collector.addToolResult("bot_google_workspace", connector(
    { id: "privateId", title: "Drive file", url: "https://drive.google.com/open?id=File_123", excerpt: "private content" },
    { title: "Gmail message", url: "https://mail.google.com/mail/u/0/#all/123abcd", excerpt: "private excerpt" },
    { title: "Calendar event", url: "https://www.google.com/calendar/event?eid=ABC%3D%3D", excerpt: "private excerpt" },
    { title: "Event without a link", excerpt: "private excerpt" },
  ));
  const result = collector.snapshot();
  assert.deepEqual(result, {
    sources: [
      source("attachment", "notes.pdf"),
      source("web", "Public source", "https://example.com/article"),
      source("web", "Another article", "http://example.com/page"),
      source("github", "https://github.com/org/repo/issues/42", "https://github.com/org/repo/issues/42"),
      source("google", "Drive file", "https://drive.google.com/open?id=File_123"),
      source("google", "Gmail message", "https://mail.google.com/mail/u/0/#all/123abcd"),
      source("google", "Calendar event", "https://www.google.com/calendar/event?eid=ABC%3D%3D"),
      source("google", "Event without a link"),
    ],
    connectorHints: [],
  });
  assert.equal(isBotTurnSources(result.sources), true);
  assert.equal(isBotConnectorHints(result.connectorHints), true);
});

test("keeps query-dependent web results as labels and projects successful browser opens", () => {
  const collector = createBotTurnSourceCollector();
  const opened = (title, url, status = 200) => ({ title, url, status, textSummary: "private page text", truncated: false });
  collector.addToolResult("bot_web_search", search(
    web("Video", "https://www.youtube.com/watch?v=123456789ab&utm_source=tracking"),
    web("Search page", "https://example.com/search?q=private+query"),
    web("Embedded application route", "https://example.com/#%2Fprivate%2Froute"),
    web("Authorization", "https://example.com/oauth2/authorize?client_id=123"),
    web("Signed Link", "https://example.com/resource?token=secret"),
  ));
  collector.addToolResult("bot_browser_open", opened("Public document", "https://example.com/public?gclid=tracking#heading"));
  collector.addToolResult("bot_browser_open", opened("Missing document", "https://example.com/missing", 404));
  collector.addToolResult("bot_browser_extract", opened("Ignored document", "https://example.com/ignored"));
  assert.deepEqual(collector.snapshot().sources, [
    source("web", "Video"),
    source("web", "Search page"),
    source("web", "Embedded application route"),
    source("web", "Public document", "https://example.com/public"),
  ]);
});

test("ignores foreign and malformed results and recognizes exact connector unavailability", () => {
  const collector = createBotTurnSourceCollector();
  const article = web("Public article", "https://example.com/article");
  collector.addToolResult("mcp_bot_web_search", search(article));
  collector.addToolResult("bot_web_search", { error: true, ...search(article) });
  collector.addToolResult("bot_web_search", JSON.stringify(search(article)));
  collector.addToolResult("bot_web_search", Object.create(search(article)));
  collector.addToolResult("bot_web_search", { results: [article] });
  collector.addToolResult("bot_read_public_url", { title: article.title, url: article.url });
  collector.addToolResult("another_connector", unavailable);
  collector.addToolResult("bot_google_workspace", "Google authorization unavailable");
  collector.addToolResult("bot_google_workspace", { ...unavailable, authorizationUrl: "https://accounts.google.com/" });
  collector.addToolResult("bot_google_workspace", { ...unavailable, truncated: true });
  collector.addToolResult("bot_google_workspace", { status: "unavailable", items: [article], truncated: false });
  collector.addToolResult("bot_github_cli", { status: "error", stdout: "", stderr: "fail", truncated: false });
  assert.deepEqual(collector.snapshot(), { sources: [], connectorHints: [] });
  collector.addToolResult("bot_github_cli", { status: "unavailable", stdout: "", stderr: "", truncated: false });
  collector.addToolResult("bot_github_cli", { status: "unavailable", stdout: "", stderr: "", truncated: false });
  collector.addToolResult("bot_google_workspace", unavailable);
  assert.deepEqual(collector.snapshot(), { sources: [], connectorHints: ["github", "google"] });
});

test("rejects unsafe source URLs and malformed wire records", () => {
  for (const item of [
    source("web", "JavaScript", "javascript:alert(1)"),
    source("web", "User info", "https://example.com@evil.test/article"),
    source("web", "Query", "https://example.com/article?q=private"),
    source("web", "Fragment", "https://example.com/article#private"),
    source("web", "OAuth", "https://example.com/%6fAuth2/authorize"),
    source("web", "OAuth provider", "https://accounts.google.com/"),
    source("web", "Uppercase host", "https://EXAMPLE.com/article"),
    source("web", "Noncanonical path", "https://example.com/docs/../article"),
    source("web", "Loopback", "https://127.0.0.1/"),
    source("web", "Oversize URL", `https://example.com/${"a".repeat(BOT_TURN_SOURCE_URL_LIMIT)}`),
    source("attachment", "Unexpected link", "https://example.com/article"),
    source("github", "OAuth", "https://github.com/login/oauth/authorize"),
    source("github", "Foreign host", "https://github.com.evil.test/org/repo/issues/42"),
    source("google", "OAuth", "https://accounts.google.com/o/oauth2/v2/auth"),
    source("google", "Non-service Google host", "https://other.google.com/calendar/event?eid=ABC"),
    source("google", "Wrong service path", "https://drive.google.com/redirect?id=File_123"),
    source("google", "Extra credential", "https://drive.google.com/open?id=File_123&token=secret"),
    source("google", "Foreign host", "https://mail.google.com.evil.test/mail/u/0/#all/abc"),
    source("web", " a leading space"),
    source("web", "Control\u202Echaracter"),
    { kind: "web", label: "Unexpected field", excerpt: "private content" },
    { kind: "web", label: "Undefined link", url: undefined },
  ]) {
    assert.equal(isBotTurnSources([item]), false, item.label);
  }
  assert.equal(isBotTurnSources(Array(1)), false);
  assert.equal(isBotConnectorHints(Array(1)), false);
  assert.equal(isBotConnectorHints(["github", "github"]), false);
  assert.equal(isBotConnectorHints(["github", "random"]), false);
  assert.equal(isBotConnectorHints(["github", "google", "google"]), false);
});

test("bounds result scanning and caps the projected turn data", () => {
  const collector = createBotTurnSourceCollector();
  const malformed = Array(100_000).fill(null);
  malformed[malformed.length - 1] = web("Outside the result bound", "https://example.com/outside");
  collector.addToolResult("bot_web_search", search({ title: "Oversize", url: `https://example.com/${"a".repeat(9_000)}` }));
  collector.addToolResult("bot_web_search", { ...search(), results: malformed });
  assert.deepEqual(collector.snapshot().sources, []);
  collector.addToolResult("bot_web_search", search(...Array.from({ length: 100 }, (_, index) =>
    web(`${"x".repeat(BOT_TURN_SOURCE_LABEL_LIMIT - 1)}🚀${"y".repeat(10_000)}`, `https://example.com/${index}`))));
  collector.addToolResult("bot_google_workspace", unavailable);
  const result = collector.snapshot();
  assert.equal(result.sources.length, BOT_TURN_SOURCE_LIMIT);
  assert.equal(result.sources.every(item => item.label === "x".repeat(BOT_TURN_SOURCE_LABEL_LIMIT - 1)), true);
  assert.equal(isBotTurnSources(result.sources), true);
  assert.equal(isBotTurnSources([...result.sources, source("web", "One too many")]), false);
  assert.deepEqual(result.connectorHints, ["google"]);
});

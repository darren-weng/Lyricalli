import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { LyricsContent } from "../api/lrclib";

const FRONTEND_DIR = path.resolve(__dirname, "..", "..", "..", "frontend", "src");
const PLAY_TEMPLATE_PATH = path.join(FRONTEND_DIR, "html", "play.ejs");
const PLAY_SCRIPT_PATH = path.join(FRONTEND_DIR, "script", "play.js");
const PLAY_STYLE_PATH = path.join(FRONTEND_DIR, "style", "play.css");

interface PlayTemplateData {
  lyricsData: LyricsContent;
  thumbnailUrl: string;
  ytUrl: string;
}

const SYNCED_PAYLOAD: PlayTemplateData = {
  lyricsData: {
    kind: "synced",
    lines: [
      { time: 1.5, text: "Hello world" },
      { time: 4.0, text: "Tom & Jerry <test>" },
    ],
  },
  thumbnailUrl: "https://example.com/thumb.jpg?a=1&b=2",
  ytUrl: "https://www.youtube.com/embed/abc123?enablejsapi=1",
};

const UNSYNCED_PAYLOAD: PlayTemplateData = {
  lyricsData: {
    kind: "unsynced",
    lines: [
      { time: null, text: "Plain line one" },
      { time: null, text: "Plain line two" },
    ],
  },
  thumbnailUrl: "",
  ytUrl: "",
};

function renderPlayTemplate(data: PlayTemplateData): string {
  const ejsModule: unknown = require("ejs");
  if (
    typeof ejsModule !== "object" ||
    ejsModule === null ||
    !("render" in ejsModule) ||
    typeof ejsModule.render !== "function"
  ) {
    throw new Error("Expected ejs module to expose a render function");
  }
  const template = fs.readFileSync(PLAY_TEMPLATE_PATH, "utf8");
  const rendered: unknown = ejsModule.render(template, data, {
    filename: PLAY_TEMPLATE_PATH,
  });
  if (typeof rendered !== "string") {
    throw new Error("Expected ejs.render to return HTML string");
  }
  return rendered;
}

function assertSharedPlayMarkup(html: string): void {
  const styleIndex = html.indexOf('href="/style/style.css"');
  const searchHeaderStyleIndex = html.indexOf('href="/style/search-header.css"');
  const playStyleIndex = html.indexOf('href="/style/play.css"');

  assert.notEqual(styleIndex, -1, "links /style/style.css");
  assert.notEqual(searchHeaderStyleIndex, -1, "links /style/search-header.css");
  assert.notEqual(playStyleIndex, -1, "links /style/play.css");
  assert.equal(
    styleIndex < searchHeaderStyleIndex && searchHeaderStyleIndex < playStyleIndex,
    true,
    "orders stylesheets as style.css, search-header.css, play.css"
  );

  assert.match(
    html,
    /<script[^>]*src="\/script\/search-header\.js"[^>]*defer[^>]*><\/script>/,
    "loads /script/search-header.js with defer"
  );
  assert.match(html, /class="search-form"/, "includes search-form class");
  assert.match(html, /method="POST"/, "posts search form");
  assert.match(html, /action="\/play"/, "submits search form to /play");
  assert.match(html, /id="search-input"/, "includes #search-input");
  assert.match(html, /name="songName"/, "keeps songName field name");
  assert.match(html, /id="clear-search"/, "includes #clear-search button");
  assert.match(html, /<main class="play-main">/, "wraps play area in main.play-main");

  const statsMatch = html.match(
    /<div id="statsContainer">([\s\S]*?)<\/div>\s*<div id="content-container">/
  );
  assert.ok(statsMatch !== null, "renders #statsContainer before #content-container");
  assert.match(
    statsMatch[1],
    /^\s*<div id="comboCounter"><\/div>\s*<div id="totalPointsOutput"><\/div>\s*<div id="accuracyOutput"><\/div>\s*<button type="button" id="restartBtn">Restart<\/button>\s*$/,
    "keeps exact four direct children inside #statsContainer"
  );

  assert.equal(html.includes('id="songName"'), false, "removes legacy id=songName");
  assert.equal(html.includes('action="play"'), false, "removes relative action=play");

  assert.match(html, /id="charInput"/, "keeps #charInput");
  assert.match(html, /id="lyrics-background"/, "keeps #lyrics-background");
  assert.match(html, /id="lyrics-container"/, "keeps #lyrics-container");
  assert.match(html, /id="audio-player"/, "keeps #audio-player");
  assert.match(html, /id="lyrics-data"/, "keeps #lyrics-data");

  const contentEndIndex = html.indexOf("</main>");
  const hintMatch = html.match(
    /<p class="restart-hint"><kbd>tab &gt; enter<\/kbd> - restart<\/p>/
  );
  assert.ok(hintMatch !== null && hintMatch.index !== undefined, "renders restart hint below player");
  assert.equal(
    hintMatch.index > html.indexOf('id="lyrics-container"') && hintMatch.index < contentEndIndex,
    true,
    "places restart hint after player inside main.play-main"
  );

  const contentCloseIndex = html.indexOf('id="content-container"');
  const finishBtnIndex = html.indexOf('id="finishBtn"');
  const resultsPanelIndex = html.indexOf('id="results-panel"');
  assert.ok(finishBtnIndex > contentCloseIndex && finishBtnIndex < hintMatch.index, "places #finishBtn between #content-container and restart hint");
  assert.ok(resultsPanelIndex > hintMatch.index && resultsPanelIndex < contentEndIndex, "places #results-panel after restart hint inside main.play-main");
  assert.match(html, /<button type="button" id="finishBtn" hidden>Finish<\/button>/, "renders #finishBtn hidden by default");
  assert.match(html, /<section id="results-panel" class="results-panel" aria-label="Song results" hidden>/, "renders #results-panel hidden by default");
}

test("play.ejs renders synced payload with shared search header and escaped output", () => {
  const html = renderPlayTemplate(SYNCED_PAYLOAD);
  assertSharedPlayMarkup(html);

  assert.match(html, /<div id="lyrics-viewport">/);
  assert.match(html, /<span class="letter">&amp;<\/span>/);
  assert.match(html, /<span class="letter">&lt;<\/span>/);
  assert.equal(html.includes("<test>"), false, "escapes angle brackets in lyrics");
  assert.match(html, /src="https:\/\/example\.com\/thumb\.jpg\?a=1&amp;b=2"/);
  assert.match(html, /"kind":"synced","times":\[1\.5,4\]/);
});

test("play.ejs renders unsynced payload with shared search header", () => {
  const html = renderPlayTemplate(UNSYNCED_PAYLOAD);
  assertSharedPlayMarkup(html);

  assert.match(html, /<div id="lyrics-viewport" class="is-unsynced">/);
  assert.match(html, /<div class="lyric unsynced" data-index="0">/);
  assert.match(html, /\{"kind":"unsynced"\}/);
});

test("play.js tracks #search-input instead of #songName", () => {
  const script = fs.readFileSync(PLAY_SCRIPT_PATH, "utf8");
  assert.equal(script.includes('"search-input"'), true, 'references "search-input"');
  assert.equal(script.includes('"songName"'), false, 'does not reference "songName"');
});

test("play.css applies dark play layout rules without bare input margin override", () => {
  const css = fs.readFileSync(PLAY_STYLE_PATH, "utf8");
  assert.equal(/^\s*input,/m.test(css), false, "omits bare input, margin-top rule");
  assert.equal(css.includes("#f0f0f0"), false, "removes light #f0f0f0 background");
  assert.equal(
    css.includes("justify-content: space-between"),
    true,
    "keeps justify-content: space-between on #statsContainer"
  );
  assert.equal(css.includes("min(75vw, 1200px)"), true, "keeps min(75vw, 1200px) width");
  assert.equal(
    css.includes("clamp(1.5rem, 2.5vw, 2.35rem)"),
    true,
    "keeps updated lyric font-size clamp"
  );
});

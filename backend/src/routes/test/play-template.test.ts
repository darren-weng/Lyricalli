import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { LyricsContent } from "../../api/lrclib";

const FRONTEND_DIR = path.resolve(__dirname, "..", "..", "..", "..", "frontend", "src");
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

  const stageRowIndex = html.indexOf('<div class="play-stage-row">');
  const contentIndex = html.indexOf('<div id="content-container">');
  const statsIndex = html.indexOf('<aside id="statsContainer" class="stats-rail" aria-label="Live stats">');
  const statsEndIndex = html.indexOf("</aside>", statsIndex);
  assert.ok(stageRowIndex !== -1, "wraps stage in .play-stage-row");
  assert.ok(
    stageRowIndex < contentIndex && contentIndex < statsIndex && statsIndex < statsEndIndex,
    "places #content-container before right-side #statsContainer rail inside .play-stage-row"
  );

  const railHtml = html.slice(statsIndex, statsEndIndex);
  assert.match(railHtml, /id="totalPointsOutput"/, "renders #totalPointsOutput in rail");
  assert.match(railHtml, /id="comboCounter"/, "renders #comboCounter in rail");
  assert.match(railHtml, /id="accuracyOutput"/, "renders #accuracyOutput in rail");
  assert.match(railHtml, /id="comboFill"/, "renders #comboFill in rail");
  assert.match(railHtml, /id="comboCapTick"/, "renders #comboCapTick in rail");
  assert.equal(railHtml.includes('id="comboGhost"'), false, "omits #comboGhost from rail");
  assert.match(railHtml, /id="comboStatus"/, "renders #comboStatus in rail");
  assert.match(railHtml, /id="accFill"/, "renders #accFill in rail");
  assert.match(railHtml, /id="accMarker"/, "renders #accMarker in rail");
  assert.equal(railHtml.includes('id="restartBtn"'), false, "keeps #restartBtn off the rail");

  for (const banned of [/\bSS\b/, /\bS 95\b/, /\bA 90\b/, /\bB 80\b/, /\bWPM\b/i, /\bCPS\b/i, /\bmult\b/i]) {
    assert.equal(banned.test(railHtml), false, `omits ${banned} from stats rail`);
  }

  assert.equal(html.includes('id="songName"'), false, "removes legacy id=songName");
  assert.equal(html.includes('action="play"'), false, "removes relative action=play");

  assert.match(html, /id="charInput"/, "keeps #charInput");
  assert.match(html, /id="lyrics-background"/, "keeps #lyrics-background");
  assert.match(html, /id="lyrics-container"/, "keeps #lyrics-container");
  assert.match(html, /id="audio-player"/, "keeps #audio-player");
  assert.match(html, /id="lyrics-data"/, "keeps #lyrics-data");

  const contentEndIndex = html.indexOf("</main>");
  const restartBtnMatch = html.match(
    /<button type="button" id="restartBtn" class="restart-btn-sr">Restart<\/button>/
  );
  assert.ok(restartBtnMatch !== null && restartBtnMatch.index !== undefined, "renders sr-only #restartBtn");
  const hintMatch = html.match(
    /<p class="restart-hint"><kbd>tab &gt; enter<\/kbd> - restart<\/p>/
  );
  assert.ok(hintMatch !== null && hintMatch.index !== undefined, "renders restart hint below player");
  assert.equal(
    restartBtnMatch.index > statsEndIndex && restartBtnMatch.index < hintMatch.index,
    true,
    "places #restartBtn inside main.play-main right before restart hint"
  );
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

function cssBlockBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match !== null, `expected CSS block for ${selector}`);
  return match[1];
}

test("play.css applies dark play layout and minimalist right-side rail rules", () => {
  const css = fs.readFileSync(PLAY_STYLE_PATH, "utf8");
  assert.equal(/^\s*input,/m.test(css), false, "omits bare input, margin-top rule");
  assert.equal(css.includes("#f0f0f0"), false, "removes light #f0f0f0 background");
  assert.equal(
    css.includes("width: min(82vw, 1180px)"),
    true,
    "sets .play-stage-row width"
  );
  assert.equal(
    css.includes("clamp(1.5rem, 2.5vw, 2.35rem)"),
    true,
    "keeps updated lyric font-size clamp"
  );

  const railBlock = cssBlockBody(css, ".stats-rail");
  assert.equal(railBlock.includes("border-left"), false, "omits border-left on .stats-rail");
  assert.equal(railBlock.includes("linear-gradient"), false, "omits linear-gradient on .stats-rail");

  const comboFillBlock = cssBlockBody(css, ".combo-fill");
  assert.equal(comboFillBlock.includes("linear-gradient"), false, "omits linear-gradient on .combo-fill");

  const accFillBlock = cssBlockBody(css, ".acc-fill");
  assert.equal(accFillBlock.includes("linear-gradient"), false, "omits linear-gradient on .acc-fill");

  const reducedMotionStart = css.indexOf("@media (prefers-reduced-motion: reduce)");
  assert.ok(reducedMotionStart !== -1, "includes prefers-reduced-motion block");
  const reducedMotionBlock = css.slice(reducedMotionStart);
  for (const selector of [".combo-fill", ".combo-cap-tick", ".acc-fill", ".acc-marker"]) {
    assert.equal(
      reducedMotionBlock.includes(selector),
      true,
      `disables transition for ${selector} under prefers-reduced-motion`
    );
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const FRONTEND_DIR = path.resolve(__dirname, "..", "..", "..", "..", "frontend", "src");
const PLAY_SCRIPT = fs.readFileSync(path.join(FRONTEND_DIR, "script", "play.js"), "utf8");
const CHECKER_SCRIPT = fs.readFileSync(path.join(FRONTEND_DIR, "script", "checker.js"), "utf8");

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type EventListenerFn = (event: FakeEvent) => void;

class FakeEvent {
  readonly type: string;
  readonly detail: Record<string, unknown> | undefined;
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  defaultPrevented = false;

  constructor(
    type: string,
    init: {
      detail?: Record<string, unknown>;
      key?: string;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
    } = {}
  ) {
    this.type = type;
    this.detail = init.detail;
    this.key = init.key ?? "";
    this.shiftKey = init.shiftKey ?? false;
    this.ctrlKey = init.ctrlKey ?? false;
    this.altKey = init.altKey ?? false;
    this.metaKey = init.metaKey ?? false;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class FakeClassList {
  private readonly set = new Set<string>();

  constructor(initial: string[] = []) {
    for (const cls of initial) {
      if (cls) this.set.add(cls);
    }
  }

  add(...names: string[]): void {
    for (const name of names) {
      if (name) this.set.add(name);
    }
  }

  remove(...names: string[]): void {
    for (const name of names) {
      this.set.delete(name);
    }
  }

  contains(name: string): boolean {
    return this.set.has(name);
  }

  toArray(): string[] {
    return Array.from(this.set);
  }
}

class FakeEventTarget {
  private readonly listeners = new Map<string, EventListenerFn[]>();

  addEventListener(type: string, listener: EventListenerFn): void {
    const existing = this.listeners.get(type);
    if (existing) {
      existing.push(listener);
    } else {
      this.listeners.set(type, [listener]);
    }
  }

  dispatchEvent(event: FakeEvent): boolean {
    const list = this.listeners.get(event.type);
    if (!list) return !event.defaultPrevented;
    for (const listener of [...list]) {
      listener(event);
    }
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeEventTarget {
  readonly tagName: string;
  id = "";
  classList: FakeClassList;
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  attributes = new Map<string, string>();
  hidden = false;
  disabled = false;
  value = "";
  offsetTop = 0;
  offsetHeight = 32;
  clientHeight = 500;
  private doc: FakeDocument;
  private rawText = "";
  rect: Rect = { left: 0, top: 0, width: 0, height: 0 };

  constructor(tagName: string, doc: FakeDocument, classes: string[] = []) {
    super();
    this.tagName = tagName.toLowerCase();
    this.doc = doc;
    this.classList = new FakeClassList(classes);
  }

  get className(): string {
    return this.classList.toArray().join(" ");
  }

  set className(value: string) {
    this.classList = new FakeClassList(
      value.split(/\s+/).filter((s) => s.length > 0)
    );
  }

  get textContent(): string {
    return this.rawText;
  }

  set textContent(value: string) {
    this.rawText = String(value);
  }

  get firstChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[0] : null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode: FakeElement, refNode: FakeElement | null): FakeElement {
    newNode.parentNode = this;
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") {
      this.id = value;
    } else if (name === "hidden") {
      this.hidden = true;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  contains(target: FakeElement | null): boolean {
    let curr = target;
    while (curr !== null) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let curr: FakeElement | null = this;
    while (curr !== null) {
      if (matchesSimpleSelector(curr, selector)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  focus(): void {
    if (!this.disabled) {
      this.doc.activeElement = this;
    }
  }

  blur(): void {
    if (this.doc.activeElement === this) {
      this.doc.activeElement = null;
    }
  }

  getBoundingClientRect(): Rect {
    return this.rect;
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  if (selector.startsWith(".")) {
    return el.classList.contains(selector.slice(1));
  }
  if (selector.startsWith("#")) {
    return el.id === selector.slice(1);
  }
  return el.tagName === selector.toLowerCase();
}

class FakeDocument extends FakeEventTarget {
  readonly byId = new Map<string, FakeElement>();
  readonly body: FakeElement;
  activeElement: FakeElement | null = null;
  readonly fonts = { ready: Promise.resolve() };

  constructor() {
    super();
    this.body = new FakeElement("body", this);
  }

  register(el: FakeElement, id: string): FakeElement {
    el.id = id;
    this.byId.set(id, el);
    return el;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }

  getElementsByTagName(tag: string): FakeElement[] {
    return this.body.querySelectorAll(tag);
  }
}

interface PlayerState {
  currentTime: number;
  duration: number;
  state: number;
  pauseCalls: number;
  seekCalls: number[];
  playCalls: number;
}

interface TestHarness {
  doc: FakeDocument;
  window: FakeEventTarget & { onYouTubeIframeAPIReady?: () => void };
  playerState: PlayerState;
  byId(id: string): FakeElement;
  emitLyricChange(index: number): void;
  typeChar(key: string, mods?: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }): void;
  typeString(text: string): void;
  emitPlayerEnded(): void;
  pressDocumentKey(key: string, shiftKey?: boolean): FakeEvent;
  collectAllText(el: FakeElement): string;
  flushRaf(): void;
  songCompleteCount(): number;
}

function createHarness(options: {
  lines: string[];
  times: number[];
  durationSec?: number;
  withLayoutRects?: boolean;
}): TestHarness {
  const doc = new FakeDocument();
  const winTarget = new FakeEventTarget();
  const win: FakeEventTarget & { onYouTubeIframeAPIReady?: () => void } = winTarget;
  const rafQueue: Array<() => void> = [];

  const playMain = new FakeElement("main", doc, ["play-main"]);
  doc.body.appendChild(playMain);

  const registerEl = (tag: string, id: string, parent: FakeElement, classes: string[] = []): FakeElement => {
    const el = doc.register(new FakeElement(tag, doc, classes), id);
    parent.appendChild(el);
    return el;
  };

  const stageRow = new FakeElement("div", doc, ["play-stage-row"]);
  playMain.appendChild(stageRow);

  const contentContainer = registerEl("div", "content-container", stageRow);
  const statsRail = registerEl("aside", "statsContainer", stageRow, ["stats-rail"]);
  registerEl("div", "totalPointsOutput", statsRail);
  registerEl("div", "comboCounter", statsRail);
  registerEl("div", "accuracyOutput", statsRail);
  registerEl("div", "comboFill", statsRail);
  const comboCapTick = registerEl("div", "comboCapTick", statsRail);
  comboCapTick.hidden = true;
  registerEl("span", "comboStatus", statsRail);
  registerEl("div", "accFill", statsRail);
  registerEl("div", "accMarker", statsRail);

  const charInput = registerEl("input", "charInput", contentContainer);
  const lyricsContainer = registerEl("div", "lyrics-container", contentContainer);
  const lyricsViewport = registerEl("div", "lyrics-viewport", lyricsContainer);
  const lyricsTrack = registerEl("div", "lyrics-track", lyricsViewport);
  registerEl("div", "skipIntro", lyricsContainer);

  for (let i = 0; i < options.lines.length; i++) {
    const lyricEl = new FakeElement("div", doc, ["lyric", "future"]);
    lyricEl.setAttribute("data-index", String(i));
    lyricEl.offsetTop = i * 48;
    const text = options.lines[i];
    for (let j = 0; j < text.length; j++) {
      const letter = new FakeElement(
        "span",
        doc,
        text[j] === " " ? ["letter", "space"] : ["letter"]
      );
      letter.textContent = text[j];
      lyricEl.appendChild(letter);
    }
    lyricsTrack.appendChild(lyricEl);
  }

  const finishBtn = registerEl("button", "finishBtn", playMain);
  finishBtn.hidden = true;
  registerEl("button", "restartBtn", playMain, ["restart-btn-sr"]);

  const resultsPanel = registerEl("section", "results-panel", playMain, ["results-panel"]);
  resultsPanel.hidden = true;
  registerEl("div", "results-score", resultsPanel);
  registerEl("div", "results-score-ratio", resultsPanel);
  registerEl("div", "results-acc", resultsPanel);
  registerEl("div", "results-chart", resultsPanel);
  registerEl("div", "results-hover-readout", resultsPanel);
  registerEl("div", "results-max-combo", resultsPanel);
  registerEl("div", "results-chars", resultsPanel);
  registerEl("button", "resultsRetryBtn", resultsPanel);

  const audioPlayer = registerEl("iframe", "audio-player", doc.body);
  audioPlayer.setAttribute("src", "https://www.youtube.com/embed/test?enablejsapi=1");

  const lyricsDataEl = registerEl("script", "lyrics-data", doc.body);
  lyricsDataEl.textContent = JSON.stringify({
    kind: "synced",
    times: options.times,
  });

  const placeholderScript = new FakeElement("script", doc);
  doc.body.appendChild(placeholderScript);

  const playerState: PlayerState = {
    currentTime: 0,
    duration: options.durationSec ?? 0,
    state: 2,
    pauseCalls: 0,
    seekCalls: [],
    playCalls: 0,
  };

  let stateChangeCb: ((event: { data: number }) => void) | null = null;
  const YT = {
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
    Player: class {
      constructor(_id: string, config: { events: { onReady: (e: { target: unknown }) => void; onStateChange: (e: { data: number }) => void } }) {
        stateChangeCb = config.events.onStateChange;
        const target = this;
        config.events.onReady({ target });
      }
      getPlayerState(): number {
        return playerState.state;
      }
      getCurrentTime(): number {
        return playerState.currentTime;
      }
      getDuration(): number {
        return playerState.duration;
      }
      playVideo(): void {
        playerState.playCalls++;
        playerState.state = 1;
      }
      pauseVideo(): void {
        playerState.pauseCalls++;
        playerState.state = 2;
      }
      seekTo(sec: number): void {
        playerState.seekCalls.push(sec);
        playerState.currentTime = sec;
      }
    },
  };

  let songCompletes = 0;
  win.addEventListener("songtypedcomplete", () => {
    songCompletes++;
  });

  const context = vm.createContext({
    window: win,
    document: doc,
    CustomEvent: FakeEvent,
    YT,
    setInterval: () => 1,
    clearInterval: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    requestAnimationFrame: (cb: () => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    console,
    Math,
    Number,
    Array,
    Set,
    JSON,
    Date,
    String,
    Boolean,
  });

  vm.runInContext(PLAY_SCRIPT, context, { filename: "play.js" });
  vm.runInContext(CHECKER_SCRIPT, context, { filename: "checker.js" });

  if (typeof win.onYouTubeIframeAPIReady === "function") {
    win.onYouTubeIframeAPIReady();
  }

  const startPlaying = (): void => {
    doc.dispatchEvent(new FakeEvent("keydown", { key: " " }));
  };
  startPlaying();

  const byId = (id: string): FakeElement => {
    const el = doc.getElementById(id);
    assert.ok(el !== null, `expected element #${id} to exist`);
    return el;
  };

  const applyLayoutRects = (): void => {
    if (!options.withLayoutRects) return;
    const chart = byId("results-chart");
    const plot = chart.querySelector(".results-chart-plot");
    if (!plot) return;
    plot.rect = { left: 40, top: 0, width: 400, height: 180 };
    const slots = plot.querySelectorAll(".chart-bar-slot");
    const width = slots.length > 0 ? 400 / slots.length : 0;
    for (let i = 0; i < slots.length; i++) {
      slots[i].rect = { left: 40 + i * width, top: 0, width, height: 180 };
    }
  };

  const flushRaf = (): void => {
    applyLayoutRects();
    while (rafQueue.length > 0) {
      const cb = rafQueue.shift();
      if (cb) cb();
    }
  };

  const collectAllText = (el: FakeElement): string => {
    const parts: string[] = [];
    if (el.textContent) parts.push(el.textContent);
    for (const child of el.children) {
      parts.push(collectAllText(child));
    }
    return parts.join(" ");
  };

  return {
    doc,
    window: win,
    playerState,
    byId,
    emitLyricChange(index: number) {
      win.dispatchEvent(new FakeEvent("lyricchange", { detail: { index } }));
    },
    typeChar(key: string, mods = {}) {
      charInput.dispatchEvent(new FakeEvent("keydown", { key, ...mods }));
    },
    typeString(text: string) {
      for (const ch of text) {
        charInput.dispatchEvent(new FakeEvent("keydown", { key: ch }));
      }
    },
    emitPlayerEnded() {
      assert.ok(stateChangeCb !== null, "expected YT player state callback");
      playerState.state = 0;
      stateChangeCb({ data: 0 });
    },
    pressDocumentKey(key: string, shiftKey = false) {
      const evt = new FakeEvent("keydown", { key, shiftKey });
      doc.dispatchEvent(evt);
      return evt;
    },
    collectAllText,
    flushRaf,
    songCompleteCount: () => songCompletes,
  };
}

test("full combo across short (10 chars) and capped (40 chars) songs awards perfect score", () => {
  const shortRun = createHarness({
    lines: ["hello", "world"],
    times: [0, 2],
    durationSec: 65,
    withLayoutRects: true,
  });
  shortRun.emitLyricChange(0);
  shortRun.typeString("hello");
  shortRun.emitLyricChange(1);
  shortRun.typeString("world");
  shortRun.byId("finishBtn").dispatchEvent(new FakeEvent("click"));
  shortRun.flushRaf();

  assert.equal(shortRun.byId("results-score").textContent, "2,510");
  assert.equal(shortRun.byId("results-score-ratio").textContent, "100.0% of 2,510");
  assert.equal(shortRun.byId("results-acc").textContent, "100%");
  assert.equal(shortRun.byId("results-max-combo").textContent, "10");
  assert.equal(shortRun.byId("results-chars").textContent, "10/0/0/0");

  const overlay = shortRun.byId("results-chart").querySelector(".combo-overlay");
  assert.ok(overlay !== null, "renders pure-CSS combo overlay");
  assert.equal(overlay.querySelectorAll(".combo-dot").length, 0, "omits combo dots");
  assert.equal(overlay.querySelectorAll(".combo-segment").length, 1, "renders connecting CSS combo segment");
  assert.equal(overlay.querySelectorAll(".accuracy-segment").length, 1, "renders connecting CSS accuracy segment");
  assert.equal(shortRun.byId("results-chart").querySelectorAll(".chart-bar-stack").length, 0, "omits stacked bar segments");
  assert.equal(shortRun.byId("results-chart").querySelectorAll(".results-axis-title").length, 2, "renders accuracy and combo y-axis titles");
  assert.equal(shortRun.byId("results-chart").querySelector(".results-x-axis-title")?.textContent, "lyrics", "renders lyrics x-axis title");
  assert.equal(shortRun.byId("results-chart").querySelectorAll("svg").length, 0, "avoids inline SVG elements");

  const longRun = createHarness({
    lines: ["abcdefghij", "klmnopqrst", "uvwxyzabcd", "efghijklmn"],
    times: [0, 2, 4, 6],
    durationSec: 120,
  });
  longRun.emitLyricChange(0);
  longRun.typeString("abcdefghij");
  longRun.emitLyricChange(1);
  longRun.typeString("klmnopqrst");
  longRun.emitLyricChange(2);
  longRun.typeString("uvwxyzabcd");
  longRun.emitLyricChange(3);
  longRun.typeString("efghijklmn");
  longRun.byId("finishBtn").dispatchEvent(new FakeEvent("click"));

  assert.equal(longRun.byId("results-score").textContent, "11,130");
  assert.equal(longRun.byId("results-score-ratio").textContent, "100.0% of 11,130");
  assert.equal(longRun.byId("results-max-combo").textContent, "40");
  assert.equal(longRun.byId("results-chars").textContent, "40/0/0/0");
});

test("single typo left unfixed vs backspaced tracks fixed count without subtracting or farming points", () => {
  const unfixed = createHarness({
    lines: ["abc"],
    times: [0],
    durationSec: 10,
  });
  unfixed.emitLyricChange(0);
  unfixed.typeString("axc");
  unfixed.byId("finishBtn").dispatchEvent(new FakeEvent("click"));

  assert.equal(unfixed.byId("results-chars").textContent, "2/1/0/0");
  assert.equal(unfixed.byId("results-score").textContent, "403");

  const fixed = createHarness({
    lines: ["abc"],
    times: [0],
    durationSec: 10,
  });
  fixed.emitLyricChange(0);
  fixed.typeString("a");
  assert.equal(fixed.byId("totalPointsOutput").textContent, "242");

  fixed.typeString("x");
  fixed.typeChar("Backspace");
  assert.equal(fixed.byId("totalPointsOutput").textContent, "242", "keeps earned points after fixing typo");

  fixed.typeChar("Backspace");
  fixed.typeChar("a");
  assert.equal(fixed.byId("totalPointsOutput").textContent, "242", "does not re-earn points on retyped letter");
  assert.equal(fixed.byId("comboCounter").textContent, "0", "does not farm combo on retyped letter");

  fixed.typeString("bc");
  fixed.byId("finishBtn").dispatchEvent(new FakeEvent("click"));

  assert.equal(fixed.byId("results-chars").textContent, "3/0/0/1");
  assert.equal(fixed.byId("results-score").textContent, "728");
});

test("line rollover records missed chars, resets combo, and updates hover readout", () => {
  const h = createHarness({
    lines: ["abcd", "ef"],
    times: [0, 3],
    durationSec: 8,
  });
  h.emitLyricChange(0);
  h.typeString("ab");
  assert.equal(h.byId("comboCounter").textContent, "2");

  h.emitLyricChange(1);
  assert.equal(h.byId("comboCounter").textContent, "0");

  h.typeString("ef");
  h.byId("finishBtn").dispatchEvent(new FakeEvent("click"));

  assert.equal(h.byId("results-chars").textContent, "4/0/2/0");

  const slots = h.byId("results-chart").querySelectorAll(".chart-bar-slot");
  assert.equal(slots.length, 2);
  assert.equal(h.byId("results-chart").querySelectorAll(".chart-break-mark").length, 0, "omits break marks");

  slots[0].dispatchEvent(new FakeEvent("click"));
  assert.equal(h.byId("results-hover-readout").textContent, '"abcd"');
  assert.equal(slots[0].classList.contains("is-active"), true);

  slots[1].dispatchEvent(new FakeEvent("focus"));
  assert.equal(h.byId("results-hover-readout").textContent, '"ef"');
  assert.equal(slots[0].classList.contains("is-active"), false);
  assert.equal(slots[1].classList.contains("is-active"), true);
});

test("final character on last playable line reveals Finish button and ignores trailing empty lines", () => {
  const h = createHarness({
    lines: ["hi", ""],
    times: [0, 3],
    durationSec: 12,
  });
  h.emitLyricChange(0);
  h.typeString("h");
  assert.equal(h.songCompleteCount(), 0);
  assert.equal(h.byId("finishBtn").hidden, true);
  assert.equal(h.byId("charInput").disabled, false);

  h.typeString("i");
  assert.equal(h.songCompleteCount(), 1);
  assert.equal(h.byId("charInput").disabled, true);
  assert.equal(h.byId("finishBtn").hidden, false);

  h.typeString("x");
  assert.equal(h.songCompleteCount(), 1, "fires songtypedcomplete once per run");

  const tabEvt = h.pressDocumentKey("Tab");
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(h.doc.activeElement, h.byId("finishBtn"));

  const playMain = h.doc.querySelector(".play-main");
  assert.ok(playMain !== null);
  assert.equal(playMain.classList.contains("is-results"), false);

  h.byId("finishBtn").dispatchEvent(new FakeEvent("click"));
  assert.equal(h.playerState.pauseCalls, 1, "pauses player when clicking Finish");
  assert.equal(h.byId("finishBtn").hidden, true);
  assert.equal(h.byId("results-panel").hidden, false);
  assert.equal(playMain.classList.contains("is-results"), true);

  const scoreBefore = h.byId("results-score").textContent;
  h.window.dispatchEvent(new FakeEvent("showresults", { detail: { durationSec: 12 } }));
  assert.equal(h.byId("results-score").textContent, scoreBefore, "showresults is idempotent");
});

test("YT.PlayerState.ENDED mid-song shows results with remaining lines counted as missed", () => {
  const h = createHarness({
    lines: ["one", "two", "three"],
    times: [0, 2, 5],
    durationSec: 0,
  });
  h.emitLyricChange(0);
  h.typeString("on");
  h.emitPlayerEnded();

  assert.equal(h.playerState.pauseCalls, 0, "does not call pauseVideo on natural ENDED");
  assert.equal(h.byId("charInput").disabled, true);
  assert.equal(h.byId("results-panel").hidden, false);
  assert.equal(h.byId("results-chars").textContent, "2/0/9/0");
  assert.equal(h.byId("results-acc").textContent, "18%");

  const retryTab = h.pressDocumentKey("Tab");
  assert.equal(retryTab.defaultPrevented, true);
  assert.equal(h.doc.activeElement, h.byId("resultsRetryBtn"));
});

test("entered line with zero typed chars on ENDED plots zero combo height", () => {
  const h = createHarness({
    lines: ["abcd", "efgh"],
    times: [0, 3],
    durationSec: 12,
    withLayoutRects: true,
  });
  h.emitLyricChange(0);
  h.typeString("abcd");
  h.emitLyricChange(1);
  h.emitPlayerEnded();
  h.flushRaf();

  assert.equal(h.byId("results-max-combo").textContent, "4");
  const segments = h.byId("results-chart").querySelectorAll(".combo-segment");
  assert.equal(segments.length, 1);
  const seg = segments[0];
  const y0 = parseFloat(seg.style.top) + 1;
  const len = parseFloat(seg.style.width);
  const angleMatch = seg.style.transform.match(/rotate\((-?[\d.]+)deg\)/);
  assert.ok(angleMatch !== null, "expected rotate transform on combo segment");
  const y1 = y0 + Math.sin((parseFloat(angleMatch[1]) * Math.PI) / 180) * len;
  assert.equal(Math.round(y0), 4, "first line peaks at top of plot (combo 4)");
  assert.equal(Math.round(y1), 176, "zero-typed second line drops to baseline (combo 0)");
  const accSegments = h.byId("results-chart").querySelectorAll(".accuracy-segment");
  assert.equal(accSegments.length, 1);
  const accY0 = parseFloat(accSegments[0].style.top) + 1;
  const accLen = parseFloat(accSegments[0].style.width);
  const accAngleMatch = accSegments[0].style.transform.match(/rotate\((-?[\d.]+)deg\)/);
  assert.ok(accAngleMatch !== null, "expected rotate transform on accuracy segment");
  const accY1 = accY0 + Math.sin((parseFloat(accAngleMatch[1]) * Math.PI) / 180) * accLen;
  assert.equal(Math.round(accY0), 4, "first line accuracy sits at 100%");
  assert.equal(Math.round(accY1), 176, "zero-typed second line accuracy drops to 0%");
});

test("Retry resets counters, re-enables input, hides results, and allows a second completed run", () => {
  const h = createHarness({
    lines: ["go"],
    times: [0],
    durationSec: 5,
  });
  h.emitLyricChange(0);
  h.typeString("go");
  h.byId("finishBtn").dispatchEvent(new FakeEvent("click"));

  const playMain = h.doc.querySelector(".play-main");
  assert.ok(playMain !== null);
  assert.equal(playMain.classList.contains("is-results"), true);
  assert.equal(h.byId("results-panel").hidden, false);

  h.byId("resultsRetryBtn").dispatchEvent(new FakeEvent("click"));
  assert.equal(playMain.classList.contains("is-results"), false);
  assert.equal(h.byId("results-panel").hidden, true);
  assert.equal(h.byId("finishBtn").hidden, true);
  assert.equal(h.byId("charInput").disabled, false);
  assert.equal(h.byId("comboCounter").textContent, "0");
  assert.equal(h.byId("totalPointsOutput").textContent, "0");
  assert.equal(h.byId("accuracyOutput").textContent, "100%");
  assert.equal(h.byId("results-chart").children.length, 0);
  assert.equal(h.byId("results-hover-readout").textContent, "");

  h.emitLyricChange(0);
  h.typeString("go");
  assert.equal(h.songCompleteCount(), 2, "fires songtypedcomplete again after retry");
  assert.equal(h.byId("finishBtn").hidden, false);
});

test("empty lyrics produce zero score with no NaN values", () => {
  const h = createHarness({
    lines: [],
    times: [],
    durationSec: 0,
  });
  h.window.dispatchEvent(new FakeEvent("showresults", { detail: { durationSec: null } }));

  assert.equal(h.byId("results-score").textContent, "0");
  assert.equal(h.byId("results-score-ratio").textContent, "0.0% of 0");
  assert.equal(h.byId("results-acc").textContent, "100%");
  assert.equal(h.byId("results-max-combo").textContent, "0");
  assert.equal(h.byId("results-chars").textContent, "0/0/0/0");
  assert.equal(h.collectAllText(h.byId("results-panel")).includes("NaN"), false);
});

test("live stats rail transitions through initial, climbing, maxed, mistake reset, and low accuracy", () => {
  const h = createHarness({
    lines: ["abcdefghij", "klmnopqrst", "uvwxyzabcd", "efghijklmn"],
    times: [0, 2, 4, 6],
    durationSec: 120,
  });

  assert.equal(h.byId("totalPointsOutput").textContent, "0");
  assert.equal(h.byId("comboCounter").textContent, "0");
  assert.equal(h.byId("accuracyOutput").textContent, "100%");
  assert.equal(h.byId("comboFill").style.height, "0%");
  assert.equal(h.byId("comboCapTick").hidden, true);
  assert.equal(h.byId("comboStatus").textContent, "0/30");
  assert.equal(h.byId("accFill").style.height, "100%");
  assert.equal(h.byId("accMarker").style.bottom, "100%");

  h.emitLyricChange(0);
  h.typeString("abcdefghij");
  h.emitLyricChange(1);
  h.typeString("klmnopqr");
  assert.equal(h.byId("comboCounter").textContent, "18");
  assert.equal(h.byId("comboFill").style.height, "60%");
  assert.equal(h.byId("comboCapTick").hidden, false);
  assert.equal(h.byId("comboCapTick").style.bottom, "60%");
  assert.equal(h.byId("comboStatus").textContent, "18/30");

  h.typeString("st");
  h.emitLyricChange(2);
  h.typeString("uvwxyzabcd");
  h.emitLyricChange(3);
  h.typeString("ef");
  assert.equal(h.byId("comboCounter").textContent, "32");
  assert.equal(h.byId("comboFill").style.height, "100%");
  assert.equal(h.byId("comboCapTick").style.bottom, "100%");
  assert.equal(h.byId("comboStatus").textContent, "max");

  h.typeString("x");
  assert.equal(h.byId("comboCounter").textContent, "0");
  assert.equal(h.byId("comboFill").style.height, "0%");
  assert.equal(h.byId("comboCapTick").hidden, true);
  assert.equal(h.byId("comboStatus").textContent, "0/30");
  assert.equal(h.byId("comboCounter").classList.contains("is-coral"), false);
  assert.equal(h.byId("comboStatus").classList.contains("is-coral"), false);
  assert.equal(h.byId("accuracyOutput").classList.contains("is-coral"), false);

  h.typeString("xxxx");
  assert.equal(h.byId("accuracyOutput").textContent, "88%");
  assert.equal(h.byId("accuracyOutput").classList.contains("is-coral"), true);
  assert.equal(h.byId("accFill").classList.contains("is-coral"), true);
  assert.equal(h.byId("accMarker").classList.contains("is-coral"), true);

  h.typeString("l");
  assert.equal(h.byId("comboCounter").textContent, "1");
  assert.equal(h.byId("comboCapTick").hidden, false);
  assert.equal(h.byId("comboStatus").textContent, "1/30");
});

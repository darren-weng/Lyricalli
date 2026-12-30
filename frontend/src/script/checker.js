(() => {
  const BASE_POINTS = 240;
  const COMBO_BONUS = 60;
  const COMBO_CAP = 30;
  const DEFAULT_READOUT = "";

  function pointsForChar(accuracy, combo) {
    return (
      accuracy *
      (BASE_POINTS + COMBO_BONUS * (Math.min(combo, COMBO_CAP) / COMBO_CAP))
    );
  }

  function perfectScoreForSong(totalChars) {
    const ramp = Math.min(totalChars, COMBO_CAP);
    const rampPoints =
      ramp * BASE_POINTS +
      (COMBO_BONUS * ramp * (ramp + 1)) / (2 * COMBO_CAP);
    const cappedPoints = (totalChars - ramp) * (BASE_POINTS + COMBO_BONUS);
    return rampPoints + cappedPoints;
  }

  function readLyricsMeta() {
    const dataEl = document.getElementById("lyrics-data");
    if (!dataEl || !dataEl.textContent) {
      return { isSynced: false };
    }
    try {
      const parsed = JSON.parse(dataEl.textContent);
      if (
        parsed &&
        parsed.kind === "synced" &&
        Array.isArray(parsed.times) &&
        parsed.times.every((t) => typeof t === "number" && Number.isFinite(t))
      ) {
        return { isSynced: true };
      }
    } catch {
      // Treat malformed metadata as unsynced instead of breaking results rendering.
    }
    return { isSynced: false };
  }

  function formatReadout(line) {
    return '"' + line.text + '"';
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function clearChildren(el) {
    if (!el) return;
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  const charInput = document.getElementById("charInput");
  const lyricsTrack = document.getElementById("lyrics-track");
  const comboCounter = document.getElementById("comboCounter");
  const totalPointsOutput = document.getElementById("totalPointsOutput");
  const accuracyOutput = document.getElementById("accuracyOutput");
  const comboFill = document.getElementById("comboFill");
  const comboCapTick = document.getElementById("comboCapTick");
  const comboStatus = document.getElementById("comboStatus");
  const accFill = document.getElementById("accFill");
  const accMarker = document.getElementById("accMarker");
  const resultsPanel = document.getElementById("results-panel");
  const resultsScore = document.getElementById("results-score");
  const resultsScoreRatio = document.getElementById("results-score-ratio");
  const resultsAcc = document.getElementById("results-acc");
  const resultsChart = document.getElementById("results-chart");
  const resultsHoverReadout = document.getElementById("results-hover-readout");
  const resultsMaxCombo = document.getElementById("results-max-combo");
  const resultsChars = document.getElementById("results-chars");
  const lyricsMeta = readLyricsMeta();
  const lyricEls = lyricsTrack
    ? Array.from(lyricsTrack.querySelectorAll(".lyric"))
    : [];

  function createLineResults() {
    return lyricEls.map((el, index) => {
      const letters = Array.from(el.querySelectorAll(".letter"));
      let text = "";
      for (let i = 0; i < letters.length; i++) {
        text += letters[i].textContent || "";
      }
      return {
        index,
        text,
        total: letters.length,
        wrong: 0,
        missed: 0,
        fixed: 0,
        comboStart: 0,
        comboEnd: 0,
        peakCombo: 0,
        visited: false,
      };
    });
  }

  let lineResults = createLineResults();
  let lastPlayableLineIndex = -1;
  for (let i = lineResults.length - 1; i >= 0; i--) {
    if (lineResults[i].total > 0) {
      lastPlayableLineIndex = i;
      break;
    }
  }

  let currentLyric = null;
  let currentLetters = [];
  let currentLetterEl = null;
  let activeLineIndex = -1;
  let letterIndex = 0;
  let spaceIndices = [-1];
  let highestLetterIndex = 0;
  let totalCharacters = 0;
  let mistakes = 0;

  let combo = 0;
  let maxCombo = 0;
  let totalPoints = 0;
  let accuracy = 1;
  let hasDispatchedSongComplete = false;
  let lastSummary = null;
  let overlayRefs = null;
  let resizeObserver = null;

  const functionKeys = new Set([
    "Shift",
    "Alt",
    "Meta",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "CapsLock",
    "Tab",
    "Enter",
    "Control",
  ]);

  function syncCurrentLetter() {
    if (currentLetterEl) {
      currentLetterEl.classList.remove("current");
      currentLetterEl = null;
    }
    if (
      currentLyric !== null &&
      letterIndex >= 0 &&
      letterIndex < currentLetters.length
    ) {
      currentLetterEl = currentLetters[letterIndex];
      currentLetterEl.classList.add("current");
    }
  }

  window.addEventListener("lyricchange", (event) => {
    const nextIndex =
      event.detail && typeof event.detail.index === "number"
        ? event.detail.index
        : -1;

    if (nextIndex <= activeLineIndex) {
      return;
    }

    if (currentLyric !== null && letterIndex < currentLetters.length) {
      const remaining = currentLetters.length - letterIndex;
      const prevLine = lineResults[activeLineIndex];
      if (prevLine) {
        prevLine.missed = remaining;
        prevLine.comboEnd = 0;
      }
      comboReset();
      mistakes += remaining;
    }

    activeLineIndex = nextIndex;
    if (nextIndex >= 0 && nextIndex < lyricEls.length) {
      currentLyric = lyricEls[nextIndex];
      currentLetters = Array.from(currentLyric.querySelectorAll(".letter"));
      totalCharacters += currentLetters.length;
      const nextLine = lineResults[nextIndex];
      if (nextLine) {
        nextLine.visited = true;
        nextLine.comboStart = combo;
        nextLine.comboEnd = combo;
        nextLine.peakCombo = combo;
      }
    } else {
      currentLyric = null;
      currentLetters = [];
    }

    updateAccuracy();
    letterIndex = 0;
    spaceIndices = [-1];
    highestLetterIndex = 0;
    syncCurrentLetter();
  });

  function buildRunSummary() {
    let songTotalChars = 0;
    let totalWrong = 0;
    let totalMissed = 0;
    let totalFixed = 0;
    const lines = [];

    for (let i = 0; i < lineResults.length; i++) {
      const lr = lineResults[i];
      const letters = lyricEls[i]
        ? Array.from(lyricEls[i].querySelectorAll(".letter"))
        : [];
      let correct = 0;
      let wrong = 0;
      let missed = 0;

      if (lr.visited) {
        for (let j = 0; j < letters.length; j++) {
          if (letters[j].classList.contains("correct")) {
            correct++;
          } else if (letters[j].classList.contains("wrong")) {
            wrong++;
          }
        }
        missed = Math.max(0, lr.total - correct - wrong);
      } else {
        missed = lr.total;
      }

      const lineAccuracy =
        lr.total === 0 ? 100 : Math.round((correct / lr.total) * 100);
      const endedMidLine = lr.visited && i === activeLineIndex && missed > 0;

      songTotalChars += lr.total;
      totalWrong += wrong;
      totalMissed += missed;
      totalFixed += lr.fixed;

      lines.push({
        index: lr.index,
        text: lr.text,
        total: lr.total,
        correct,
        wrong,
        missed,
        fixed: lr.fixed,
        accuracy: lineAccuracy,
        comboStart: lr.comboStart,
        comboEnd: endedMidLine ? 0 : lr.comboEnd,
        peakCombo: correct === 0 ? 0 : lr.peakCombo,
        visited: lr.visited,
      });
    }

    const totalCorrect = Math.max(0, songTotalChars - totalWrong - totalMissed);
    const finalAccuracy =
      songTotalChars === 0
        ? 1
        : Math.max(0, (songTotalChars - totalWrong - totalMissed) / songTotalChars);
    const perfectScore = perfectScoreForSong(songTotalChars);
    const scoreRatio =
      perfectScore === 0 ? 0 : Math.max(0, Math.min(1, totalPoints / perfectScore));

    return {
      lines,
      songTotalChars,
      totalCorrect,
      totalWrong,
      totalMissed,
      totalFixed,
      accuracy: finalAccuracy,
      totalPoints,
      perfectScore,
      scoreRatio,
      maxCombo,
    };
  }

  function layoutComboOverlay() {
    if (!overlayRefs || !lastSummary) return;
    const { plotEl, overlayEl, slots, playableLines } = overlayRefs;
    clearChildren(overlayEl);
    if (
      slots.length === 0 ||
      typeof plotEl.getBoundingClientRect !== "function"
    ) {
      return;
    }

    const plotRect = plotEl.getBoundingClientRect();
    if (!plotRect || plotRect.width <= 0 || plotRect.height <= 0) {
      return;
    }

    const comboScale = Math.max(1, lastSummary.maxCombo);
    const comboPoints = [];
    const accuracyPoints = [];
    for (let i = 0; i < slots.length; i++) {
      const slotRect = slots[i].getBoundingClientRect();
      const x = slotRect.left - plotRect.left + slotRect.width / 2;
      const comboRatio =
        lastSummary.maxCombo === 0 ? 0 : playableLines[i].peakCombo / comboScale;
      const comboY = plotRect.height - comboRatio * (plotRect.height - 8) - 4;
      comboPoints.push({ x, y: comboY });

      const accRatio = playableLines[i].accuracy / 100;
      const accY = plotRect.height - accRatio * (plotRect.height - 8) - 4;
      accuracyPoints.push({ x, y: accY });
    }

    function appendSegments(points, className) {
      for (let i = 0; i < points.length - 1; i++) {
        const curr = points[i];
        const next = points[i + 1];
        const dx = next.x - curr.x;
        const dy = next.y - curr.y;
        const len = Math.hypot(dx, dy);
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        const seg = createEl("span", className);
        seg.style.left = curr.x + "px";
        seg.style.top = curr.y - 1 + "px";
        seg.style.width = len + "px";
        seg.style.transform = "rotate(" + angle + "deg)";
        overlayEl.appendChild(seg);
      }
    }

    appendSegments(accuracyPoints, "accuracy-segment");
    appendSegments(comboPoints, "combo-segment");
  }

  function renderChart(summary) {
    if (!resultsChart) return;
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    overlayRefs = null;
    clearChildren(resultsChart);

    if (resultsHoverReadout) {
      resultsHoverReadout.textContent = DEFAULT_READOUT;
    }

    const playableLines = summary.lines.filter((line) => line.total > 0);
    if (playableLines.length === 0) {
      resultsChart.appendChild(
        createEl("div", "results-chart-empty", "No playable lines to display.")
      );
      return;
    }

    const frame = createEl("div", "results-chart-frame");
    const leftTitle = createEl("div", "results-axis-title results-axis-title-left");
    leftTitle.setAttribute("aria-hidden", "true");
    leftTitle.appendChild(createEl("span", "", "accuracy"));

    const leftAxis = createEl("div", "results-y-axis results-y-axis-left");
    leftAxis.setAttribute("aria-hidden", "true");
    leftAxis.appendChild(createEl("span", "", "100%"));
    leftAxis.appendChild(createEl("span", "", "50%"));
    leftAxis.appendChild(createEl("span", "", "0%"));

    const plotEl = createEl("div", "results-chart-plot");
    const gridlines = createEl("div", "results-gridlines");
    gridlines.setAttribute("aria-hidden", "true");
    gridlines.appendChild(createEl("span", "results-gridline"));
    gridlines.appendChild(createEl("span", "results-gridline"));
    gridlines.appendChild(createEl("span", "results-gridline"));

    const barsEl = createEl("div", "results-chart-bars");
    const slots = [];
    let activeSlot = null;

    function selectSlot(slot, line) {
      if (activeSlot) {
        activeSlot.classList.remove("is-active");
      }
      activeSlot = slot;
      slot.classList.add("is-active");
      if (resultsHoverReadout) {
        resultsHoverReadout.textContent = formatReadout(line);
      }
    }

    for (let i = 0; i < playableLines.length; i++) {
      const line = playableLines[i];
      const slot = createEl("button", "chart-bar-slot");
      slot.setAttribute("type", "button");
      slot.setAttribute("data-index", String(line.index));
      slot.setAttribute("aria-label", formatReadout(line));

      slot.addEventListener("mouseenter", () => selectSlot(slot, line));
      slot.addEventListener("focus", () => selectSlot(slot, line));
      slot.addEventListener("click", () => selectSlot(slot, line));

      barsEl.appendChild(slot);
      slots.push(slot);
    }

    const overlayEl = createEl("div", "combo-overlay");
    overlayEl.setAttribute("aria-hidden", "true");

    plotEl.appendChild(gridlines);
    plotEl.appendChild(barsEl);
    plotEl.appendChild(overlayEl);

    const rightAxis = createEl("div", "results-y-axis results-y-axis-right");
    rightAxis.setAttribute("aria-hidden", "true");
    rightAxis.appendChild(createEl("span", "", String(summary.maxCombo)));
    rightAxis.appendChild(
      createEl("span", "", String(Math.round(summary.maxCombo / 2)))
    );
    rightAxis.appendChild(createEl("span", "", "0"));

    const rightTitle = createEl("div", "results-axis-title results-axis-title-right");
    rightTitle.setAttribute("aria-hidden", "true");
    rightTitle.appendChild(createEl("span", "", "combo"));

    frame.appendChild(leftTitle);
    frame.appendChild(leftAxis);
    frame.appendChild(plotEl);
    frame.appendChild(rightAxis);
    frame.appendChild(rightTitle);
    resultsChart.appendChild(frame);

    const xTitle = createEl("div", "results-x-axis-title", "lyrics");
    xTitle.setAttribute("aria-hidden", "true");
    resultsChart.appendChild(xTitle);

    overlayRefs = { plotEl, overlayEl, slots, playableLines };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(layoutComboOverlay);
    } else {
      layoutComboOverlay();
    }

    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(layoutComboOverlay);
      resizeObserver.observe(plotEl);
    }
  }

  function renderResults(summary) {
    lastSummary = summary;
    if (resultsScore) {
      resultsScore.textContent = Math.round(summary.totalPoints).toLocaleString();
    }
    if (resultsScoreRatio) {
      resultsScoreRatio.textContent =
        (summary.scoreRatio * 100).toFixed(1) +
        "% of " +
        Math.round(summary.perfectScore).toLocaleString();
    }
    if (resultsAcc) {
      resultsAcc.textContent = Math.round(summary.accuracy * 100) + "%";
    }
    if (resultsMaxCombo) {
      resultsMaxCombo.textContent = String(summary.maxCombo);
    }
    if (resultsChars) {
      resultsChars.textContent =
        summary.totalCorrect +
        "/" +
        summary.totalWrong +
        "/" +
        summary.totalMissed +
        "/" +
        summary.totalFixed;
    }
    renderChart(summary);
  }

  window.addEventListener("showresults", () => {
    renderResults(buildRunSummary());
  });

  window.addEventListener("resize", () => {
    if (lastSummary && resultsPanel && !resultsPanel.hidden) {
      layoutComboOverlay();
    }
  });

  function resetGame() {
    currentLyric = null;
    currentLetters = [];
    currentLetterEl = null;
    activeLineIndex = -1;
    letterIndex = 0;
    spaceIndices = [-1];
    highestLetterIndex = 0;
    totalCharacters = 0;
    mistakes = 0;
    combo = 0;
    maxCombo = 0;
    totalPoints = 0;
    accuracy = 1;
    hasDispatchedSongComplete = false;
    lastSummary = null;
    overlayRefs = null;
    lineResults = createLineResults();

    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }

    if (lyricsTrack) {
      const letters = lyricsTrack.querySelectorAll(".letter");
      for (let i = 0; i < letters.length; i++) {
        letters[i].classList.remove("correct", "wrong", "current");
      }
    }

    if (charInput) {
      charInput.value = "";
    }

    updateHud();
    if (resultsChart) {
      clearChildren(resultsChart);
    }
    if (resultsHoverReadout) {
      resultsHoverReadout.textContent = DEFAULT_READOUT;
    }
  }

  window.addEventListener("gamerestart", resetGame);

  if (charInput) {
    charInput.addEventListener("keydown", inputHandler);
  }

  function inputHandler(event) {
    if (!currentLyric || functionKeys.has(event.key)) {
      return;
    }

    if (letterIndex >= currentLetters.length && event.key !== "Backspace") {
      return;
    }

    if (
      (event.metaKey || event.altKey || event.ctrlKey) &&
      event.key === "Backspace"
    ) {
      handleBackspace("word");
      return;
    }

    if (event.key === "Backspace") {
      handleBackspace("character");
      return;
    }

    const currentLetter = currentLetters[letterIndex];
    if (event.key === currentLetter.textContent) {
      if (currentLetter.textContent === " ") {
        spaceIndices.push(letterIndex);
      }
      currentLetter.classList.add("correct");

      const isNewProgress = letterIndex >= highestLetterIndex;
      letterIndex++;
      pointsCalc(isNewProgress);
      syncCurrentLetter();
    } else {
      currentLetter.classList.add("wrong");
      letterIndex++;
      mistakes++;
      const line = lineResults[activeLineIndex];
      if (line) {
        line.comboEnd = 0;
      }

      updateAccuracy();
      comboReset();
      syncCurrentLetter();
    }

    if (
      !hasDispatchedSongComplete &&
      lyricsMeta.isSynced &&
      lastPlayableLineIndex !== -1 &&
      activeLineIndex === lastPlayableLineIndex &&
      letterIndex >= currentLetters.length
    ) {
      hasDispatchedSongComplete = true;
      window.dispatchEvent(new CustomEvent("songtypedcomplete"));
    }
  }

  function setClassFlag(el, className, active) {
    if (!el) return;
    if (active) {
      el.classList.add(className);
    } else {
      el.classList.remove(className);
    }
  }

  function deriveHudState() {
    const isMaxed = combo >= COMBO_CAP;
    const accPct = Math.max(0, Math.min(100, Math.round(accuracy * 100)));
    const fillPct = isMaxed ? 100 : Math.round((combo / COMBO_CAP) * 1000) / 10;

    return {
      scoreText: Math.round(totalPoints).toLocaleString(),
      comboText: String(combo),
      accText: accPct + "%",
      accPct,
      accIsLow: accPct < 90,
      fillPct,
      showCapTick: combo > 0,
      statusText: isMaxed ? "max" : combo + "/" + COMBO_CAP,
    };
  }

  function updateHud() {
    const hud = deriveHudState();

    if (totalPointsOutput) {
      totalPointsOutput.textContent = hud.scoreText;
    }
    if (comboCounter) {
      comboCounter.textContent = hud.comboText;
    }
    if (accuracyOutput) {
      accuracyOutput.textContent = hud.accText;
    }
    if (comboFill) {
      comboFill.style.height = hud.fillPct + "%";
    }
    if (comboCapTick) {
      comboCapTick.hidden = !hud.showCapTick;
      comboCapTick.style.bottom = hud.fillPct + "%";
    }
    if (comboStatus) {
      comboStatus.textContent = hud.statusText;
    }
    if (accFill) {
      accFill.style.height = hud.accPct + "%";
    }
    if (accMarker) {
      accMarker.style.bottom = hud.accPct + "%";
    }

    setClassFlag(accuracyOutput, "is-coral", hud.accIsLow);
    setClassFlag(accFill, "is-coral", hud.accIsLow);
    setClassFlag(accMarker, "is-coral", hud.accIsLow);
  }

  function comboReset() {
    combo = 0;
    updateHud();
  }

  function pointsCalc(isNewProgress) {
    updateAccuracy();

    if (isNewProgress) {
      highestLetterIndex = letterIndex;
      combo++;
      if (combo > maxCombo) {
        maxCombo = combo;
      }
      const line = lineResults[activeLineIndex];
      if (line) {
        line.peakCombo = Math.max(line.peakCombo, combo);
        line.comboEnd = combo;
      }
      totalPoints += pointsForChar(accuracy, combo);
    }

    updateHud();
  }

  function handleBackspace(type) {
    if (letterIndex <= 0) {
      return;
    }

    const lastSpaceIndex = spaceIndices[spaceIndices.length - 1];
    if (letterIndex === lastSpaceIndex + 1 && lastSpaceIndex !== -1) {
      spaceIndices.pop();
    }

    const line = lineResults[activeLineIndex];

    if (type === "character") {
      letterIndex--;
      const currentLetter = currentLetters[letterIndex];
      if (currentLetter.classList.contains("wrong")) {
        mistakes--;
        if (line) {
          line.fixed++;
        }
      }
      currentLetter.classList.remove("wrong", "correct");
    } else {
      const stopSpaceIndex = spaceIndices[spaceIndices.length - 1];
      for (let i = letterIndex - 1; i > stopSpaceIndex; i--) {
        const letter = currentLetters[i];
        if (letter.classList.contains("wrong")) {
          mistakes--;
          if (line) {
            line.fixed++;
          }
        }
        letter.classList.remove("wrong", "correct");
      }
      letterIndex = stopSpaceIndex + 1;
    }

    if (line) {
      line.comboEnd = 0;
    }

    updateAccuracy();
    comboReset();
    syncCurrentLetter();
  }

  function updateAccuracy() {
    if (totalCharacters === 0) {
      accuracy = 1;
    } else {
      accuracy = Math.max(0, (totalCharacters - mistakes) / totalCharacters);
    }
    updateHud();
  }

  updateHud();
})();

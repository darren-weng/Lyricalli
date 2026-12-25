(() => {
  function readLyricsData() {
    const dataEl = document.getElementById("lyrics-data");
    if (!dataEl || !dataEl.textContent) {
      return { kind: "unsynced" };
    }
    try {
      const parsed = JSON.parse(dataEl.textContent);
      if (
        parsed &&
        parsed.kind === "synced" &&
        Array.isArray(parsed.times) &&
        parsed.times.every((t) => typeof t === "number" && Number.isFinite(t))
      ) {
        return { kind: "synced", times: parsed.times };
      }
    } catch {
      // Treat malformed embedded metadata as unsynced instead of crashing playback.
    }
    return { kind: "unsynced" };
  }

  function findActiveIndex(times, currTime) {
    if (times.length === 0 || currTime < times[0]) {
      return -1;
    }
    let low = 0;
    let high = times.length - 1;
    let result = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (times[mid] <= currTime) {
        result = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return result;
  }

  const lyricsData = readLyricsData();
  const lyricsContainer = document.getElementById("lyrics-container");
  const lyricsViewport = document.getElementById("lyrics-viewport");
  const lyricsTrack = document.getElementById("lyrics-track");
  const lyricEls = lyricsTrack
    ? Array.from(lyricsTrack.querySelectorAll(".lyric"))
    : [];
  const skipIntro = document.getElementById("skipIntro");
  const charInput = document.getElementById("charInput");
  const searchInput = document.getElementById("search-input");
  const clearSearchBtn = document.getElementById("clear-search");
  const searchForm = searchInput ? searchInput.closest(".search-form") : null;
  const audioPlayer = document.getElementById("audio-player");
  const restartBtn = document.getElementById("restartBtn");

  const rawAudioSrc = audioPlayer ? audioPlayer.getAttribute("src") : "";
  const hasAudio = Boolean(rawAudioSrc && rawAudioSrc.trim() !== "");

  const isSynced =
    lyricsData.kind === "synced" &&
    lyricEls.length > 0 &&
    lyricsData.times.length > 0;
  const times = isSynced ? lyricsData.times : [];
  const hasIntro = isSynced && times.length > 0 && times[0] > 0;

  let player = null;
  let timestampTracker = null;
  let introSkipTimer = null;
  let restartSettleTimer = null;
  let activeIndex = -1;
  let maxReachedTime = 0;
  let isRestarting = false;
  let phase = hasAudio ? "loading" : "playing";

  function focusInput() {
    if (charInput) {
      charInput.focus({ preventScroll: true });
    }
  }

  function updatePromptPill() {
    if (!skipIntro) {
      return;
    }
    if (phase === "loading") {
      skipIntro.textContent = "Loading audio...";
      skipIntro.classList.add("is-visible");
    } else if (phase === "ready") {
      skipIntro.textContent = "Press Space to start";
      skipIntro.classList.add("is-visible");
    } else if (phase === "intro" && activeIndex === -1 && hasIntro) {
      skipIntro.textContent = "[music] (press space to skip)";
      skipIntro.classList.add("is-visible");
    } else {
      skipIntro.classList.remove("is-visible");
    }
  }

  if (lyricsContainer) {
    lyricsContainer.addEventListener("click", () => {
      focusInput();
      if (phase === "ready") {
        startPlayback();
      }
    });
  }

  function updateTrackPosition(index) {
    if (!lyricsViewport || !lyricsTrack || lyricEls.length === 0) {
      return;
    }
    const targetEl = index >= 0 ? lyricEls[index] : lyricEls[0];
    const offset =
      lyricsViewport.clientHeight * 0.42 -
      (targetEl.offsetTop + targetEl.offsetHeight / 2);
    lyricsTrack.style.transform = `translate3d(0, ${offset}px, 0)`;
  }

  function applyActiveIndex(nextIndex, { forceScroll = false } = {}) {
    const clampedIndex =
      nextIndex < 0 ? -1 : Math.min(nextIndex, lyricEls.length - 1);
    const targetIndex =
      clampedIndex < activeIndex ? activeIndex : clampedIndex;
    const changed = targetIndex !== activeIndex;

    for (let i = 0; i < lyricEls.length; i++) {
      const el = lyricEls[i];
      el.classList.remove("past", "active", "future");
      if (targetIndex === -1 || i > targetIndex) {
        el.classList.add("future");
      } else if (i < targetIndex) {
        el.classList.add("past");
      } else {
        el.classList.add("active");
      }
    }

    if (targetIndex >= 0 && phase === "intro") {
      phase = "playing";
      updatePromptPill();
    }

    if (changed || forceScroll) {
      updateTrackPosition(targetIndex);
    }

    if (changed) {
      activeIndex = targetIndex;
      window.dispatchEvent(
        new CustomEvent("lyricchange", { detail: { index: activeIndex } })
      );
    }
  }

  function syncLyrics() {
    if (
      isRestarting ||
      !isSynced ||
      !player ||
      typeof player.getCurrentTime !== "function"
    ) {
      return;
    }
    const currTime = player.getCurrentTime();
    if (typeof currTime !== "number" || !Number.isFinite(currTime)) {
      return;
    }
    // Tolerate 1.0s of backward jitter so YouTube keyframe rounding does not oscillate seeks.
    if (currTime < maxReachedTime - 1.0) {
      if (typeof player.seekTo === "function") {
        player.seekTo(maxReachedTime, true);
      }
      return;
    }
    maxReachedTime = Math.max(maxReachedTime, currTime);
    const nextIndex = findActiveIndex(times, currTime);
    applyActiveIndex(nextIndex);
  }

  function startSyncLoop() {
    if (timestampTracker !== null) {
      return;
    }
    timestampTracker = setInterval(syncLyrics, 80);
  }

  function stopSyncLoop() {
    if (timestampTracker === null) {
      return;
    }
    clearInterval(timestampTracker);
    timestampTracker = null;
  }

  function startPlayback() {
    if (
      phase !== "ready" ||
      !player ||
      typeof player.playVideo !== "function"
    ) {
      return;
    }
    player.playVideo();
    phase = hasIntro ? "intro" : "playing";
    updatePromptPill();
    focusInput();
  }

  function skipIntroMusic() {
    if (
      phase !== "intro" ||
      !player ||
      typeof player.seekTo !== "function"
    ) {
      return;
    }
    phase = "playing";
    updatePromptPill();
    player.seekTo(Math.max(0, times[0] - times[0] / 8), true);
    if (introSkipTimer !== null) {
      clearTimeout(introSkipTimer);
    }
    introSkipTimer = setTimeout(() => {
      introSkipTimer = null;
      syncLyrics();
    }, 120);
    focusInput();
  }

  function restartGame() {
    if (introSkipTimer !== null) {
      clearTimeout(introSkipTimer);
      introSkipTimer = null;
    }
    if (restartSettleTimer !== null) {
      clearInterval(restartSettleTimer);
      restartSettleTimer = null;
    }
    stopSyncLoop();
    maxReachedTime = 0;
    activeIndex = -1;

    if (isSynced) {
      applyActiveIndex(-1, { forceScroll: true });
    }

    window.dispatchEvent(new CustomEvent("gamerestart"));
    focusInput();

    if (player && typeof player.seekTo === "function" && phase !== "loading") {
      isRestarting = true;
      phase = hasIntro ? "intro" : "playing";
      updatePromptPill();
      player.seekTo(0, true);
      if (typeof player.playVideo === "function") {
        player.playVideo();
      }
      const deadline = Date.now() + 1000;
      restartSettleTimer = setInterval(() => {
        const currTime =
          typeof player.getCurrentTime === "function"
            ? player.getCurrentTime()
            : NaN;
        const settled =
          typeof currTime === "number" &&
          Number.isFinite(currTime) &&
          currTime < 1.0;
        if (settled || Date.now() >= deadline) {
          clearInterval(restartSettleTimer);
          restartSettleTimer = null;
          isRestarting = false;
          if (isSynced) {
            startSyncLoop();
            syncLyrics();
          }
        }
      }, 50);
    } else {
      updatePromptPill();
    }
  }

  function isSearchControlFocused() {
    return Boolean(
      (searchForm && searchForm.contains(document.activeElement)) ||
        (searchInput && document.activeElement === searchInput) ||
        (clearSearchBtn && document.activeElement === clearSearchBtn)
    );
  }

  function keydownHandler(event) {
    if (isSearchControlFocused()) {
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && restartBtn) {
      event.preventDefault();
      if (document.activeElement === restartBtn) {
        focusInput();
      } else {
        restartBtn.focus();
      }
      return;
    }
    if (event.key === "Escape" && document.activeElement === restartBtn) {
      event.preventDefault();
      focusInput();
      return;
    }
    if (document.activeElement === restartBtn) {
      return;
    }
    if (event.key === " ") {
      if (phase === "loading") {
        event.preventDefault();
        return;
      }
      if (phase === "ready") {
        event.preventDefault();
        startPlayback();
        return;
      }
      if (phase === "intro") {
        event.preventDefault();
        skipIntroMusic();
        return;
      }
    }
  }

  function onPlayerReady(event) {
    if (
      typeof event.target.getPlayerState === "function" &&
      event.target.getPlayerState() === YT.PlayerState.PLAYING
    ) {
      phase = hasIntro ? "intro" : "playing";
      if (isSynced) {
        startSyncLoop();
        syncLyrics();
      }
    } else {
      phase = "ready";
    }
    updatePromptPill();
  }

  function onPlayerStateChange(event) {
    if (event.data === YT.PlayerState.PLAYING) {
      if (phase === "ready") {
        phase = hasIntro ? "intro" : "playing";
        updatePromptPill();
      }
      if (!isRestarting) {
        syncLyrics();
        if (isSynced) {
          startSyncLoop();
        }
      }
    } else {
      stopSyncLoop();
    }
  }

  function onYouTubeIframeAPIReady() {
    player = new YT.Player("audio-player", {
      events: {
        onReady: onPlayerReady,
        onStateChange: onPlayerStateChange,
      },
    });
  }

  window.onYouTubeIframeAPIReady = onYouTubeIframeAPIReady;

  updatePromptPill();

  if (restartBtn) {
    restartBtn.addEventListener("click", restartGame);
  }

  if (audioPlayer || restartBtn) {
    document.addEventListener("keydown", keydownHandler);
  }

  if (isSynced) {
    applyActiveIndex(-1, { forceScroll: true });

    window.addEventListener("resize", () => {
      applyActiveIndex(activeIndex, { forceScroll: true });
    });

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        applyActiveIndex(activeIndex, { forceScroll: true });
      });
    }
  }

  if (hasAudio) {
    const tag = document.createElement("script");
    tag.id = "iframe-script";
    tag.src = "https://www.youtube.com/iframe_api";
    const firstScriptTag = document.getElementsByTagName("script")[0];
    firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
  }

  if (!isSearchControlFocused()) {
    focusInput();
  }
})();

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
  const songNameInput = document.getElementById("songName");

  if (lyricsContainer && charInput) {
    lyricsContainer.addEventListener("click", () => {
      charInput.focus();
    });
  }

  const isSynced =
    lyricsData.kind === "synced" &&
    lyricEls.length > 0 &&
    lyricsData.times.length > 0;
  const times = isSynced ? lyricsData.times : [];

  let player = null;
  let timestampTracker = null;
  let activeIndex = -1;
  let maxReachedTime = 0;
  let skipToBeginning = false;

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

    if (skipIntro) {
      skipIntro.classList.toggle(
        "is-visible",
        targetIndex === -1 && times.length > 0 && times[0] > 0
      );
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
    if (!isSynced || !player || typeof player.getCurrentTime !== "function") {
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

  function spaceHandler(event) {
    if (document.activeElement === songNameInput) {
      return;
    }
    if (
      activeIndex === -1 &&
      !skipToBeginning &&
      times.length > 0 &&
      times[0] > 0 &&
      event.key === " "
    ) {
      event.preventDefault();
      if (!player || typeof player.seekTo !== "function") {
        return;
      }
      skipToBeginning = true;
      player.seekTo(Math.max(0, times[0] - times[0] / 8), true);
      setTimeout(syncLyrics, 120);
    }
  }

  function onPlayerReady(event) {
    syncLyrics();
    if (
      typeof event.target.getPlayerState === "function" &&
      event.target.getPlayerState() === YT.PlayerState.PLAYING
    ) {
      startSyncLoop();
    }
  }

  function onPlayerStateChange(event) {
    syncLyrics();
    if (event.data === YT.PlayerState.PLAYING) {
      startSyncLoop();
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

    document.addEventListener("keydown", spaceHandler);

    const tag = document.createElement("script");
    tag.id = "iframe-script";
    tag.src = "https://www.youtube.com/iframe_api";
    const firstScriptTag = document.getElementsByTagName("script")[0];
    firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
  }
})();

(() => {
  "use strict";

  const DEBOUNCE_MS = 350;
  const MIN_QUERY_LENGTH = 2;
  const MAX_QUERY_LENGTH = 80;
  const MAX_CACHE_ENTRIES = 50;

  const searchInput = document.getElementById("search-input");
  const clearButton = document.getElementById("clear-search");
  if (!searchInput || !clearButton) return;

  const searchForm = searchInput.closest(".search-form");
  const listbox = document.getElementById("search-suggestions");

  const clientCache = new Map();
  let debounceTimer = null;
  let activeController = null;
  let requestId = 0;
  let options = [];
  let activeIndex = -1;
  let renderedQueryKey = "";

  const normalizeQuery = (raw) =>
    String(raw || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, MAX_QUERY_LENGTH)
      .trimEnd();

  const initialsFor = (label) => {
    const cleaned = String(label || "").trim().replace(/\s+/g, " ");
    if (!cleaned) return "?";
    const words = cleaned.split(" ");
    if (words.length >= 2) {
      const first = Array.from(words[0])[0] || "";
      const second = Array.from(words[1])[0] || "";
      return (first + second).toUpperCase();
    }
    return Array.from(words[0]).slice(0, 2).join("").toUpperCase();
  };

  const fallbackToneClass = (label) => {
    const text = String(label || "");
    let sum = 0;
    for (const ch of text) {
      sum += ch.codePointAt(0) || 0;
    }
    return "art-tone-" + (sum % 6);
  };

  const isSafeHttpsUrl = (value) => {
    if (typeof value !== "string" || !value.startsWith("https://")) {
      return false;
    }
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  };

  const isSafeInternalHref = (href, prefix) =>
    typeof href === "string" && href.startsWith(prefix);

  const isSuggestPayload = (value) =>
    Boolean(
      value &&
        typeof value === "object" &&
        Array.isArray(value.artists) &&
        Array.isArray(value.albums) &&
        Array.isArray(value.songs)
    );

  const cacheGet = (key) => {
    if (!clientCache.has(key)) return undefined;
    const value = clientCache.get(key);
    clientCache.delete(key);
    clientCache.set(key, value);
    return value;
  };

  const cacheSet = (key, value) => {
    if (value.degraded) return;
    clientCache.delete(key);
    clientCache.set(key, value);
    while (clientCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = clientCache.keys().next().value;
      if (oldestKey === undefined) break;
      clientCache.delete(oldestKey);
    }
  };

  const syncClearButton = () => {
    clearButton.classList.toggle("is-visible", searchInput.value.length > 0);
  };

  const cancelPending = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (activeController !== null) {
      activeController.abort();
      activeController = null;
    }
  };

  const setActiveIndex = (nextIndex) => {
    if (activeIndex >= 0 && options[activeIndex]) {
      options[activeIndex].classList.remove("is-active");
      options[activeIndex].setAttribute("aria-selected", "false");
    }
    if (nextIndex < 0 || nextIndex >= options.length) {
      activeIndex = -1;
      searchInput.removeAttribute("aria-activedescendant");
      return;
    }
    activeIndex = nextIndex;
    const el = options[activeIndex];
    el.classList.add("is-active");
    el.setAttribute("aria-selected", "true");
    searchInput.setAttribute("aria-activedescendant", el.id);
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  };

  const closeDropdown = () => {
    requestId += 1;
    cancelPending();
    if (!listbox) return;
    listbox.hidden = true;
    searchInput.setAttribute("aria-expanded", "false");
    setActiveIndex(-1);
  };

  const submitSong = (songName) => {
    if (!searchForm) return;
    searchInput.value = songName;
    syncClearButton();
    closeDropdown();
    if (typeof searchForm.requestSubmit === "function") {
      searchForm.requestSubmit();
    } else {
      searchForm.submit();
    }
  };

  const buildThumb = (label, thumbnailUrl, fallbackUrl, isArtist) => {
    const wrap = document.createElement("div");
    wrap.className = isArtist ? "suggest-thumb is-artist" : "suggest-thumb";

    const fallbackEl = document.createElement("div");
    fallbackEl.className = `art-fallback ${fallbackToneClass(label)}`;
    fallbackEl.setAttribute("aria-hidden", "true");
    fallbackEl.textContent = initialsFor(label);

    if (isSafeHttpsUrl(thumbnailUrl)) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = thumbnailUrl;
      const safeFallback =
        isSafeHttpsUrl(fallbackUrl) && fallbackUrl !== thumbnailUrl
          ? fallbackUrl
          : "";
      if (safeFallback) {
        img.dataset.fallbackSrc = safeFallback;
      }
      fallbackEl.classList.add("is-hidden");
      img.addEventListener("error", () => {
        const nextSrc = img.dataset.fallbackSrc || "";
        if (nextSrc) {
          delete img.dataset.fallbackSrc;
          img.src = nextSrc;
          return;
        }
        img.classList.add("is-hidden");
        fallbackEl.classList.remove("is-hidden");
      });
      wrap.appendChild(img);
    }

    wrap.appendChild(fallbackEl);
    return wrap;
  };

  const buildMeta = (title, subtitle) => {
    const meta = document.createElement("div");
    meta.className = "suggest-meta";

    const titleEl = document.createElement("span");
    titleEl.className = "suggest-title";
    titleEl.textContent = title;
    meta.appendChild(titleEl);

    if (subtitle) {
      const subEl = document.createElement("span");
      subEl.className = "suggest-sub";
      subEl.textContent = subtitle;
      meta.appendChild(subEl);
    }
    return meta;
  };

  const createGroup = (id, headingText) => {
    const group = document.createElement("div");
    group.className = "suggest-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", id);

    const heading = document.createElement("div");
    heading.className = "suggest-heading";
    heading.id = id;
    heading.textContent = headingText;
    group.appendChild(heading);

    return group;
  };

  const renderStatus = (message) => {
    if (!listbox) return;
    const status = document.createElement("div");
    status.className = "suggest-status";
    status.textContent = message;
    listbox.appendChild(status);
  };

  const renderPayload = (payload, queryKey) => {
    if (!listbox) return;
    listbox.textContent = "";
    options = [];
    activeIndex = -1;
    searchInput.removeAttribute("aria-activedescendant");
    renderedQueryKey = queryKey;

    const addOption = (el) => {
      el.className = "suggest-item";
      el.id = `suggest-opt-${options.length}`;
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", "false");
      options.push(el);
      return el;
    };

    if (payload.artists.length > 0) {
      const group = createGroup("suggest-heading-artists", "Artists");
      for (const artist of payload.artists) {
        if (!artist || typeof artist.browseId !== "string" || typeof artist.name !== "string") {
          continue;
        }
        const href = `/artist/${encodeURIComponent(artist.browseId)}`;
        if (!isSafeInternalHref(href, "/artist/")) continue;
        const row = addOption(document.createElement("a"));
        row.href = href;
        row.appendChild(
          buildThumb(artist.name, artist.thumbnailUrl, artist.fallbackThumbnailUrl, true)
        );
        row.appendChild(buildMeta(artist.name, "Artist"));
        group.appendChild(row);
      }
      if (group.children.length > 1) {
        listbox.appendChild(group);
      }
    }

    if (payload.albums.length > 0) {
      const group = createGroup("suggest-heading-albums", "Albums");
      for (const album of payload.albums) {
        if (!album || typeof album.browseId !== "string" || typeof album.title !== "string") {
          continue;
        }
        const href = `/album/${encodeURIComponent(album.browseId)}`;
        if (!isSafeInternalHref(href, "/album/")) continue;
        const parts = ["Album"];
        if (album.artist) parts.push(album.artist);
        if (album.year) parts.push(album.year);
        const row = addOption(document.createElement("a"));
        row.href = href;
        row.appendChild(
          buildThumb(album.title, album.thumbnailUrl, album.fallbackThumbnailUrl, false)
        );
        row.appendChild(buildMeta(album.title, parts.join(" \u2022 ")));
        group.appendChild(row);
      }
      if (group.children.length > 1) {
        listbox.appendChild(group);
      }
    }

    if (payload.songs.length > 0) {
      const group = createGroup("suggest-heading-songs", "Songs");
      for (const song of payload.songs) {
        if (!song || typeof song.title !== "string" || typeof song.songName !== "string") {
          continue;
        }
        const parts = [];
        if (song.artist) parts.push(song.artist);
        if (song.album) parts.push(song.album);
        const row = addOption(document.createElement("button"));
        row.type = "button";
        row.appendChild(
          buildThumb(song.title, song.thumbnailUrl, song.fallbackThumbnailUrl, false)
        );
        row.appendChild(buildMeta(song.title, parts.join(" \u2022 ")));
        row.addEventListener("click", () => submitSong(song.songName));
        group.appendChild(row);
      }
      if (group.children.length > 1) {
        listbox.appendChild(group);
      }
    }

    if (options.length === 0) {
      renderStatus(
        payload.degraded
          ? "Suggestions are temporarily unavailable."
          : "No matching artists, albums, or songs."
      );
    } else if (payload.degraded) {
      renderStatus("Some suggestions are temporarily unavailable.");
    }

    listbox.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
  };

  const fetchSuggestions = async (query, queryKey, currentRequestId) => {
    const controller = new AbortController();
    activeController = controller;
    try {
      const response = await fetch(
        `/api/suggest?q=${encodeURIComponent(query)}`,
        {
          signal: controller.signal,
          headers: { Accept: "application/json" },
        }
      );
      if (currentRequestId !== requestId) return;
      if (!response.ok) {
        renderPayload(
          { query, artists: [], albums: [], songs: [], degraded: true },
          ""
        );
        return;
      }
      const data = await response.json();
      if (currentRequestId !== requestId) return;
      if (!isSuggestPayload(data)) {
        renderPayload(
          { query, artists: [], albums: [], songs: [], degraded: true },
          ""
        );
        return;
      }
      cacheSet(queryKey, data);
      renderPayload(data, data.degraded ? "" : queryKey);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (currentRequestId !== requestId) return;
      renderPayload(
        { query, artists: [], albums: [], songs: [], degraded: true },
        ""
      );
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  const scheduleLookup = () => {
    requestId += 1;
    const currentRequestId = requestId;
    cancelPending();

    const query = normalizeQuery(searchInput.value);
    if (query.length < MIN_QUERY_LENGTH) {
      renderedQueryKey = "";
      if (listbox) {
        listbox.hidden = true;
        listbox.textContent = "";
      }
      options = [];
      activeIndex = -1;
      searchInput.setAttribute("aria-expanded", "false");
      searchInput.removeAttribute("aria-activedescendant");
      return;
    }

    const queryKey = query.toLowerCase();
    const cached = cacheGet(queryKey);
    if (cached !== undefined) {
      renderPayload(cached, queryKey);
      return;
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void fetchSuggestions(query, queryKey, currentRequestId);
    }, DEBOUNCE_MS);
  };

  syncClearButton();

  searchInput.addEventListener("input", () => {
    syncClearButton();
    scheduleLookup();
  });

  searchInput.addEventListener("focus", () => {
    const query = normalizeQuery(searchInput.value);
    if (query.length < MIN_QUERY_LENGTH || !listbox) return;
    const queryKey = query.toLowerCase();
    const cached = cacheGet(queryKey);
    if (cached !== undefined && (listbox.hidden || renderedQueryKey !== queryKey)) {
      renderPayload(cached, queryKey);
    }
  });

  searchInput.addEventListener("keydown", (event) => {
    if (!listbox) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (listbox.hidden) {
        const query = normalizeQuery(searchInput.value);
        if (query.length >= MIN_QUERY_LENGTH) {
          const queryKey = query.toLowerCase();
          const cached = cacheGet(queryKey);
          if (cached !== undefined) {
            renderPayload(cached, queryKey);
          }
        }
      }
      if (listbox.hidden || options.length === 0) return;
      event.preventDefault();
      if (event.key === "ArrowDown") {
        setActiveIndex((activeIndex + 1) % options.length);
      } else {
        setActiveIndex(activeIndex <= 0 ? options.length - 1 : activeIndex - 1);
      }
      return;
    }

    if (event.key === "Enter") {
      if (!listbox.hidden && activeIndex >= 0 && options[activeIndex]) {
        event.preventDefault();
        options[activeIndex].click();
      }
      return;
    }

    if (event.key === "Escape") {
      if (!listbox.hidden) {
        event.preventDefault();
        closeDropdown();
      }
    }
  });

  clearButton.addEventListener("click", () => {
    searchInput.value = "";
    clearButton.classList.remove("is-visible");
    renderedQueryKey = "";
    closeDropdown();
    if (listbox) {
      listbox.textContent = "";
    }
    options = [];
    searchInput.focus();
  });

  document.addEventListener("click", (event) => {
    if (!searchForm || !listbox || listbox.hidden) return;
    if (!(event.target instanceof Node) || !searchForm.contains(event.target)) {
      closeDropdown();
    }
  });
})();

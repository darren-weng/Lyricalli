(() => {
  "use strict";

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  function updateShelfArrows(track) {
    const prev = document.querySelector(
      `.scroll-arrow[data-target="${track.id}"][data-dir="-1"]`
    );
    const next = document.querySelector(
      `.scroll-arrow[data-target="${track.id}"][data-dir="1"]`
    );
    if (!prev || !next) return;
    prev.disabled = track.scrollLeft <= 2;
    next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
  }

  const tracks = Array.from(document.querySelectorAll(".shelf-track"));
  for (const track of tracks) {
    if (!track.id) continue;
    updateShelfArrows(track);
    track.addEventListener("scroll", () => updateShelfArrows(track), {
      passive: true,
    });
  }

  const arrows = Array.from(document.querySelectorAll(".scroll-arrow"));
  for (const button of arrows) {
    button.addEventListener("click", () => {
      const targetId = button.dataset.target;
      const direction = Number(button.dataset.dir);
      if (!targetId || (direction !== -1 && direction !== 1)) return;
      const track = document.getElementById(targetId);
      if (!track) return;
      const distance = Math.max(320, track.clientWidth * 0.78);
      track.scrollBy({
        left: direction * distance,
        behavior: reducedMotionQuery.matches ? "auto" : "smooth",
      });
    });
  }

  window.addEventListener("resize", () => {
    for (const track of tracks) {
      if (track.id) updateShelfArrows(track);
    }
  });

  function revealFallback(img) {
    img.classList.add("is-hidden");
    const wrapper = img.parentElement;
    if (!wrapper) return;
    const fallback = wrapper.querySelector(".art-fallback");
    if (fallback) fallback.classList.remove("is-hidden");
  }

  function handleImageError(img) {
    const fallbackSrc = (img.dataset.fallbackSrc || "").trim();
    const currentAttr = img.getAttribute("src") || "";
    if (
      fallbackSrc &&
      !img.dataset.triedFallback &&
      fallbackSrc !== img.currentSrc &&
      fallbackSrc !== currentAttr
    ) {
      img.dataset.triedFallback = "1";
      img.src = fallbackSrc;
      return;
    }
    revealFallback(img);
  }

  const artworkImages = Array.from(document.querySelectorAll(".art-wrap img"));
  for (const img of artworkImages) {
    img.addEventListener("error", () => handleImageError(img));
    if (img.complete && img.naturalWidth === 0) {
      handleImageError(img);
    }
  }

  const searchInput = document.getElementById("search-input");
  const clearButton = document.getElementById("clear-search");
  if (searchInput && clearButton) {
    const syncClearButton = () => {
      clearButton.classList.toggle("is-visible", searchInput.value.length > 0);
    };
    syncClearButton();
    searchInput.addEventListener("input", syncClearButton);
    clearButton.addEventListener("click", () => {
      searchInput.value = "";
      clearButton.classList.remove("is-visible");
      searchInput.focus();
    });
  }
})();

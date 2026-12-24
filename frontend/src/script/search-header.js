(() => {
  "use strict";

  const searchInput = document.getElementById("search-input");
  const clearButton = document.getElementById("clear-search");
  if (!searchInput || !clearButton) return;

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
})();

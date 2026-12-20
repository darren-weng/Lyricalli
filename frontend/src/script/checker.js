(() => {
  const charInput = document.getElementById("charInput");
  const lyricsTrack = document.getElementById("lyrics-track");
  const comboCounter = document.getElementById("comboCounter");
  const totalPointsOutput = document.getElementById("totalPointsOutput");
  const accuracyOutput = document.getElementById("accuracyOutput");
  const lyricEls = lyricsTrack
    ? Array.from(lyricsTrack.querySelectorAll(".lyric"))
    : [];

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
  let totalPoints = 0;
  let accuracy = 1;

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
      comboReset();
      mistakes += currentLetters.length - letterIndex;
    }

    activeLineIndex = nextIndex;
    if (nextIndex >= 0 && nextIndex < lyricEls.length) {
      currentLyric = lyricEls[nextIndex];
      currentLetters = Array.from(currentLyric.querySelectorAll(".letter"));
      totalCharacters += currentLetters.length;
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
    totalPoints = 0;
    accuracy = 1;

    if (lyricsTrack) {
      const letters = lyricsTrack.querySelectorAll(".letter");
      for (let i = 0; i < letters.length; i++) {
        letters[i].classList.remove("correct", "wrong", "current");
      }
    }

    if (charInput) {
      charInput.value = "";
    }

    if (comboCounter) {
      comboCounter.textContent = "combo: 0";
    }
    if (totalPointsOutput) {
      totalPointsOutput.textContent = "points: 0";
    }
    if (accuracyOutput) {
      accuracyOutput.textContent = "accuracy 100%";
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

      updateAccuracy();
      comboReset();
      syncCurrentLetter();
    }
  }

  function comboReset() {
    combo = 0;
    comboCounter.textContent = "combo: " + combo;
  }

  function pointsCalc(isNewProgress) {
    updateAccuracy();

    if (isNewProgress) {
      highestLetterIndex = letterIndex;
      combo++;
      totalPoints += accuracy * (300 * (combo / 88));
    }

    comboCounter.textContent = "combo: " + combo;
    totalPointsOutput.textContent = "points: " + Math.round(totalPoints);
  }

  function handleBackspace(type) {
    if (letterIndex <= 0) {
      return;
    }

    const lastSpaceIndex = spaceIndices[spaceIndices.length - 1];
    if (letterIndex === lastSpaceIndex + 1 && lastSpaceIndex !== -1) {
      spaceIndices.pop();
    }

    if (type === "character") {
      letterIndex--;
      const currentLetter = currentLetters[letterIndex];
      if (currentLetter.classList.contains("wrong")) {
        mistakes--;
      }
      currentLetter.classList.remove("wrong", "correct");
    } else {
      const stopSpaceIndex = spaceIndices[spaceIndices.length - 1];
      for (let i = letterIndex - 1; i > stopSpaceIndex; i--) {
        const letter = currentLetters[i];
        if (letter.classList.contains("wrong")) {
          mistakes--;
        }
        letter.classList.remove("wrong", "correct");
      }
      letterIndex = stopSpaceIndex + 1;
    }

    updateAccuracy();
    comboReset();
    syncCurrentLetter();
  }

  function updateAccuracy() {
    if (totalCharacters === 0) {
      accuracy = 1;
      accuracyOutput.textContent = "accuracy 100%";
      return;
    }
    accuracy = Math.max(0, (totalCharacters - mistakes) / totalCharacters);
    accuracyOutput.textContent = "accuracy " + Math.round(accuracy * 100) + "%";
  }
})();

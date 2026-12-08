import games from "./games.json" with { type: "json" };

const page = document.getElementById("page-container");

const STORAGE_KEY = "jimmyGamesRecentlyPlayed";
const MAX_RECENT = 5;
const MAX_POPULAR = 3;

let globalCounts = {};
let currentBlobURL = null;

function getToken() {
  return localStorage.getItem("auth_token") || localStorage.getItem("token");
}

function getGameKey(game) {
  return game.slug || game.url;
}

async function fetchGlobalPlayCounts() {
  try {
    const response = await fetch("/api/play-count");

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    return data.counts || {};
  } catch (error) {
    document.write("Could not fetch global play counts:", error);
    return {};
  }
}

async function incrementGlobalPlayCount(gameData) {
  try {
    const token = getToken();

    const response = await fetch("/api/play-count", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        gameKey: getGameKey(gameData),
      }),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    if (data.counts) {
      globalCounts = data.counts;
    }

    if (data.newBadges?.length) {
      showBadgeNotifications(data.newBadges);
    }

    return true;
  } catch (error) {
    console.error("Could not update global plays:", error);
    return false;
  }
}

function showBadgeNotifications(badges) {
  badges.forEach((badge) => {
    const notification = document.createElement("div");

    notification.className = "badge-notification";
    notification.textContent = `Badge unlocked: ${badge.name}`;

    Object.assign(notification.style, {
      position: "fixed",
      right: "20px",
      bottom: "20px",
      zIndex: "100000",
      padding: "15px 20px",
      background: "#5C87F8",
      color: "white",
      borderRadius: "10px",
      fontFamily: "Arial, sans-serif",
      boxShadow: "0 4px 15px rgba(0,0,0,0.2)",
    });

    document.body.appendChild(notification);

    setTimeout(() => {
      notification.remove();
    }, 4000);
  });
}

function getMostPopular() {
  return [...games]
    .filter((game) => (globalCounts[getGameKey(game)] || 0) > 0)
    .sort(
      (a, b) =>
        (globalCounts[getGameKey(b)] || 0) - (globalCounts[getGameKey(a)] || 0),
    )
    .slice(0, MAX_POPULAR);
}

function getRecentlyPlayed() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];

    return saved
      .map((key) => games.find((game) => getGameKey(game) === key))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function saveRecentlyPlayed(gameData) {
  const key = getGameKey(gameData);

  let recent = getRecentlyPlayed().filter((game) => getGameKey(game) !== key);

  recent.unshift(gameData);
  recent = recent.slice(0, MAX_RECENT);

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(recent.map(getGameKey)));
  } catch (error) {
    console.error("Could not save recently played games:", error);
  }
}

function createGameButton(gameData, id) {
  const btn = document.createElement("button");

  const key = getGameKey(gameData);
  const plays = globalCounts[key] || 0;

  btn.id = `game-${id}`;
  btn.className = "game-card";

  btn.textContent = gameData.name;

  if (plays > 0) {
    btn.title = `${plays.toLocaleString()} global plays`;
  }

  btn.addEventListener("click", () => {
    loadGame(gameData);
  });

  return btn;
}

function createSection(title, gamesList, sectionId) {
  if (!gamesList.length) return null;

  const section = document.createElement("section");
  section.className = "game-section";

  const heading = document.createElement("h2");
  heading.textContent = title;

  const menu = document.createElement("div");
  menu.className = "game-grid";

  if (sectionId) {
    menu.id = sectionId;
  }

  gamesList.forEach((game, index) => {
    menu.appendChild(createGameButton(game, `${sectionId || "all"}-${index}`));
  });

  section.append(heading, menu);

  return section;
}

async function createGameButtons() {
  if (!page) return;

  page.replaceChildren();

  globalCounts = await fetchGlobalPlayCounts();

  const allSection = createSection("All Games", games, "all-games");

  const popularSection = createSection(
    "Most Popular",
    getMostPopular(),
    "popular-games",
  );

  const recentSection = createSection(
    "Recently Played",
    getRecentlyPlayed(),
    "recent-games",
  );

  if (allSection) page.appendChild(allSection);
  if (popularSection) page.appendChild(popularSection);
  if (recentSection) page.appendChild(recentSection);
}

async function loadGame(gameData) {
  if (!page) return;

  page.replaceChildren();

  const loading = document.createElement("div");

  loading.textContent = `Loading ${gameData.name}...`;

  Object.assign(loading.style, {
    fontFamily: "monospace",
    color: "#07f5f5",
    textAlign: "center",
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    fontSize: "20px",
    letterSpacing: "1px",
  });

  page.appendChild(loading);

  try {
    const response = await fetch(gameData.url);

    if (!response.ok) {
      throw new Error(`HTTP status ${response.status}`);
    }

    let html = await response.text();

    const baseUrl = new URL(".", gameData.url).href;
    const baseTag = `<base href="${baseUrl}">`;

    if (/<base\s/i.test(html)) {
      html = html.replace(/<base\s[^>]*>/i, baseTag);
    } else if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (match) => match + baseTag);
    } else {
      html = baseTag + html;
    }

    const blob = new Blob([html], {
      type: "text/html",
    });

    const blobURL = URL.createObjectURL(blob);

    if (currentBlobURL) {
      URL.revokeObjectURL(currentBlobURL);
    }

    currentBlobURL = blobURL;

    saveRecentlyPlayed(gameData);

    await incrementGlobalPlayCount(gameData);

    const backButton = document.createElement("button");

    backButton.id = "back-button";
    backButton.textContent = "BACK";

    Object.assign(backButton.style, {
      position: "absolute",
      top: "10px",
      left: "10px",
      zIndex: "10000",
    });

    const iframe = document.createElement("iframe");

    iframe.id = "game-frame";
    iframe.sandbox = "allow-scripts allow-same-origin allow-downloads";
    iframe.src = blobURL;

    Object.assign(iframe.style, {
      width: "100%",
      height: "100%",
      border: "none",
      position: "absolute",
      top: "0",
      left: "0",
      background: "black",
    });

    page.replaceChildren(backButton, iframe);
    
iframe.focus();

    backButton.addEventListener("click", () => {
      if (currentBlobURL) {
        URL.revokeObjectURL(currentBlobURL);
        currentBlobURL = null;
      }

      createGameButtons();
    });
  } catch (error) {
    page.replaceChildren();

    const message = document.createElement("div");
    message.style.color = "red";
    message.style.fontFamily = "monospace";

    const title = document.createElement("p");
    title.textContent = `FAILED TO LOAD ${gameData.name.toUpperCase()}`;

    const errorText = document.createElement("p");
    errorText.textContent = error.message;

    const retryButton = document.createElement("button");
    retryButton.id = "retry-button";
    retryButton.textContent = "RETRY";

    const backButton = document.createElement("button");
    backButton.id = "back-button";
    backButton.textContent = "BACK";

    message.append(title, errorText, retryButton, backButton);
    page.appendChild(message);

    retryButton.addEventListener("click", () => {
      loadGame(gameData);
    });

    backButton.addEventListener("click", () => {
      createGameButtons();
    });
  }
}

createGameButtons();

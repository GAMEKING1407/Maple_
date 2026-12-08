const badgeContainer = document.getElementById("badges");
const token = localStorage.getItem("token");

let badgeDefinitions = [];
let unlockedBadges = [];

async function fetchBadges() {
  try {
    const response = await fetch("/api/badges");

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    badgeDefinitions = await response.json();

    await fetchUserBadges();
    displayBadges();
  } catch (error) {
    console.error("Could not load badges:", error);
  }
}

async function fetchUserBadges() {
  if (!token) {
    unlockedBadges = [];
    return;
  }

  try {
    const response = await fetch("/api/profile", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    unlockedBadges = data.badges?.unlocked || [];
  } catch (error) {
    console.error("Could not load user badges:", error);
  }
}

function displayBadges() {
  if (!badgeContainer) return;

  badgeContainer.innerHTML = "";

  badgeDefinitions.forEach((badge) => {
    const unlocked = unlockedBadges.includes(badge.id);

    const card = document.createElement("div");
    card.className = `badge-card ${unlocked ? "unlocked" : "locked"}`;

    const name = document.createElement("h3");
    name.textContent = unlocked ? badge.name : "???";

    const tier = document.createElement("span");
    tier.className = `badge-tier ${badge.tier}`;
    tier.textContent = badge.tier;

    const category = document.createElement("p");
    category.textContent = badge.info.category.replaceAll("_", " ");

    const value = document.createElement("p");
    value.textContent = `Required: ${badge.info.value}`;

    const status = document.createElement("p");
    status.textContent = unlocked ? "Unlocked" : "Locked";

    card.append(name, tier, category, value, status);
    badgeContainer.appendChild(card);
  });
}

console.log();

async function refreshBadges() {
  await fetchUserBadges();
  displayBadges();
}

fetchBadges();

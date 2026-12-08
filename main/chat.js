const heading = document.getElementById("heading");
const page = document.getElementById("page");
const chatForm = document.getElementById("chat-form");
const chatFormInput = document.getElementById("chat-input");
const chatContainer = document.getElementById("chat-container");

const myAcc = document.getElementById("me");

const setupContainer = document.getElementById("setup-container");
const setupForm = document.getElementById("setup-form");
const usernameInput = document.getElementById("username-input");
const passwordInput = document.getElementById("password-input");
const authTitle = document.getElementById("auth-title");
const authSubmitBtn = document.getElementById("auth-submit-btn");
const toggleAuthBtn = document.getElementById("toggle-auth-mode");
const authError = document.getElementById("auth-error");

let username = "";
let playerId = null;
let socket = null;
let isRegisterMode = false;

function getToken() {
  return localStorage.getItem("auth_token") || localStorage.getItem("token");
}

function saveToken(token) {
  localStorage.setItem("auth_token", token);
  localStorage.setItem("token", token);
}

function clearToken() {
  localStorage.removeItem("auth_token");
  localStorage.removeItem("token");
}

function showError(message) {
  if (authError) {
    authError.textContent = message;
  }
}

function setAuthLoading(loading) {
  if (authSubmitBtn) {
    authSubmitBtn.disabled = loading;
    authSubmitBtn.textContent = loading
      ? "Please wait..."
      : isRegisterMode
        ? "Register"
        : "Sign In";
  }
}

toggleAuthBtn?.addEventListener("click", () => {
  isRegisterMode = !isRegisterMode;

  if (authTitle) {
    authTitle.textContent = isRegisterMode ? "Create Account" : "Sign In";
  }

  if (authSubmitBtn) {
    authSubmitBtn.textContent = isRegisterMode ? "Register" : "Sign In";
  }

  if (toggleAuthBtn) {
    toggleAuthBtn.textContent = isRegisterMode
      ? "Already have an account? Sign In"
      : "Need an account? Register";
  }

  showError("");
});

setupForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  showError("");

  const chosenName = usernameInput?.value.trim();
  const password = passwordInput?.value;

  if (!chosenName || !password) {
    showError("Enter your username and password.");
    return;
  }

  const endpoint = isRegisterMode ? "/api/register" : "/api/login";

  setAuthLoading(true);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: chosenName,
        password,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Authentication failed.");
    }

    let token = data.token;

    if (isRegisterMode) {
      const loginResponse = await fetch("/api/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: chosenName,
          password,
        }),
      });

      const loginData = await loginResponse.json();

      if (!loginResponse.ok) {
        throw new Error(
          loginData.error || "Account created, but automatic sign in failed.",
        );
      }

      token = loginData.token;
    }

    if (!token) {
      throw new Error("Server did not return an authentication token.");
    }

    saveToken(token);

    username = chosenName;
    passwordInput.value = "";

    initWebSocket(token);
  } catch (error) {
    console.error("Authentication error:", error);
    showError(error.message || "Something went wrong.");
  } finally {
    setAuthLoading(false);
  }
});

function initWebSocket(token) {
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING)
  ) {
    socket.close();
  }

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";

  socket = new WebSocket(
    `${protocol}//${window.location.host}/?token=${encodeURIComponent(token)}`,
  );

  socket.onopen = () => {
    console.log("Connected to server");
  };

  socket.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);

      switch (data.type) {
        case "init":
          playerId = data.id;
          username = data.username;

          if (heading) {
            heading.textContent = `Welcome, ${username}!`;
          }

          if (setupContainer) {
            setupContainer.style.display = "none";
          }

          if (page) {
            page.style.display = "block";
          }

          displayAccount(data);
          break;

        case "history":
          loadHistory(data.messages || []);
          break;

        case "chat":
          addMessage(data.username || "Guest", data.text);
          break;

        case "state":
          break;

        default:
          console.log("Unknown message:", data);
      }
    } catch (error) {
      console.error("Message parsing error:", error);
    }
  };

  socket.onclose = (event) => {
    console.log("Disconnected from server:", event.code, event.reason);

    if (event.code === 4001) {
      clearToken();

      if (page) page.style.display = "none";
      if (setupContainer) setupContainer.style.display = "block";

      showError("Session expired. Please sign in again.");
    }
  };

  socket.onerror = (error) => {
    console.error("WebSocket error:", error);
  };
}

async function displayAccount(data) {
  if (!myAcc) return;

  myAcc.replaceChildren();

  const accountName = document.createElement("h2");
  accountName.id = "account-name";
  accountName.textContent = username;

  const streak = document.createElement("div");
  streak.id = "streak-count";
  streak.textContent = `${data.streak || 0} Day Streak`;

  const badgeHeading = document.createElement("h3");
  badgeHeading.textContent = "Badges";
  badgeHeading.id = "badge-heading";

  const badgeContainer = document.createElement("div");
  badgeContainer.id = "account-badges";

  myAcc.append(accountName, streak, badgeHeading, badgeContainer);

  await fetchAccountBadges(badgeContainer);
}

async function fetchAccountBadges(container) {
  const token = getToken();

  if (!token) return;

  try {
    const [profileResponse, definitionsResponse] = await Promise.all([
      fetch("/api/profile", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }),
      fetch("/api/badges"),
    ]);

    if (!profileResponse.ok || !definitionsResponse.ok) {
      throw new Error("Could not fetch badges.");
    }

    const profile = await profileResponse.json();
    const definitions = await definitionsResponse.json();

    const unlocked = new Set((profile.badges?.unlocked || []).map(String));

    container.replaceChildren();

    if (unlocked.size === 0) {
      const empty = document.createElement("p");
      empty.textContent = "No badges unlocked yet.";
      container.appendChild(empty);
      return;
    }

    definitions
      .filter((badge) => unlocked.has(String(badge.id)))
      .forEach((badge) => {
        const badgeElement = document.createElement("div");

        badgeElement.className = `account-badge-${badge.tier}`;

        const name = document.createElement("strong");
        name.textContent = badge.name;

        badgeElement.append(name);
        container.appendChild(badgeElement);
      });
  } catch (error) {
    console.error("Could not load account badges:", error);
    container.textContent = "Could not load badges.";
  }
}

function loadHistory(messages) {
  if (!chatContainer) return;

  chatContainer.replaceChildren();

  messages.forEach((msg) => {
    addMessage(msg.username || "Guest", msg.text || "");
  });

  chatContainer.scrollTop = chatContainer.scrollHeight;
}

function addMessage(sender, message) {
  if (!chatContainer) return;

  const element = document.createElement("div");
  element.className = "chat-message";

  const name = document.createElement("strong");
  name.textContent = `${sender}: `;

  const content = document.createElement("span");
  content.textContent = message;

  element.append(name, content);
  chatContainer.appendChild(element);

  chatContainer.scrollTop = chatContainer.scrollHeight;
}

chatForm?.addEventListener("submit", (event) => {
  event.preventDefault();

  const text = chatFormInput?.value.trim();

  if (!text) return;

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    console.error("WebSocket is not connected!");
    return;
  }

  socket.send(
    JSON.stringify({
      type: "chat",
      text,
    }),
  );

  chatFormInput.value = "";
});

function restoreSession() {
  const savedToken = getToken();

  if (savedToken) {
    initWebSocket(savedToken);
  }
}

restoreSession();

require("dotenv").config();

const Groq = require('groq-sdk');

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

async function request() {
  const completion = await groq.chat.completions.create({
    messages: [{ role: 'user', content: 'Hello from server.js!' }],
    model: 'llama-3.3-70b-versatile',
  });

  console.log(completion.choices[0]?.message?.content);
}

request();

const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { OpenRouter } = require("@openrouter/sdk");

const PORT = process.env.PORT || 8080;
const JWT_SECRET =
  process.env.JWT_SECRET || "jimmy-games-development-secret-change-me";
const MAX_MESSAGES = 100;
const TICK_RATE = 30;
const DB_FILE = path.join(__dirname, "db.json");
const PLAY_COUNTS_FILE = path.join(__dirname, "play-counts.json");
const BADGES_FILE = path.join(__dirname, "badges.json");
const MAIN_DIR = path.resolve(__dirname, "..", "main");
const GAMES_FILE = path.join(MAIN_DIR, "games.json");

function loadGames() {
  try {
    const games = JSON.parse(fs.readFileSync(GAMES_FILE, "utf8"));

    if (!Array.isArray(games)) {
      throw new Error("games.json must contain an array");
    }

    return games;
  } catch (error) {
    console.error("Games loading failed:", error);
    return [];
  }
}

let gameDefinitions = loadGames();

let badgeDefinitions = [];

try {
  badgeDefinitions = JSON.parse(fs.readFileSync(BADGES_FILE, "utf8"));

  if (!Array.isArray(badgeDefinitions)) {
    throw new Error("badges.json must contain an array");
  }
} catch (error) {
  console.error("Badge loading failed:", error);
}

const chatHistory = [];
const players = {};

function loadUsers() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, "{}");
    }

    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid user database");
    }

    for (const user of Object.values(data)) {
      if (!user || typeof user !== "object") continue;

      if (typeof user.streak !== "number") {
        user.streak = 0;
      }

      if (typeof user.lastActiveDate !== "string") {
        user.lastActiveDate = null;
      }

      if (!user.stats || typeof user.stats !== "object") {
        user.stats = {};
      }

      user.stats.totalPlaytime ??= 0;
      user.stats.gamesPlayed ??= 0;
      user.stats.daysActive ??= 0;
      user.stats.gamesLaunched ??= 0;
      user.stats.tokens ??= 0;

      if (!Array.isArray(user.stats.playedGames)) {
        user.stats.playedGames = [];
      }

      if (!user.badges || typeof user.badges !== "object") {
        user.badges = {};
      }

      if (!Array.isArray(user.badges.unlocked)) {
        user.badges.unlocked = [];
      }

      if (!Array.isArray(user.badges.equipped)) {
        user.badges.equipped = [];
      }
    }

    return data;
  } catch (error) {
    console.error("Database loading failed:", error);
    return {};
  }
}

let usersDB = loadUsers();

function saveUsers() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(usersDB, null, 2), "utf8");
  } catch (error) {
    console.error("Database save failed:", error);
    throw error;
  }
}

function loadPlayCounts() {
  try {
    if (!fs.existsSync(PLAY_COUNTS_FILE)) {
      fs.writeFileSync(PLAY_COUNTS_FILE, "{}");
    }

    const data = JSON.parse(fs.readFileSync(PLAY_COUNTS_FILE, "utf8"));

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid play counts database");
    }

    const counts = Object.create(null);

    for (const [key, value] of Object.entries(data)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        counts[key] = Math.floor(value);
      }
    }

    return counts;
  } catch (error) {
    console.error("Play counts loading failed:", error);
    return Object.create(null);
  }
}

let playCounts = loadPlayCounts();

function savePlayCounts() {
  const tempFile = PLAY_COUNTS_FILE + ".tmp";

  fs.writeFileSync(tempFile, JSON.stringify(playCounts, null, 2));
  fs.renameSync(tempFile, PLAY_COUNTS_FILE);
}

function updateBadges(user) {
  if (!user || typeof user !== "object") return [];

  user.stats ||= {};

  user.badges ||= {
    unlocked: [],
    equipped: [],
  };

  if (!Array.isArray(user.badges.unlocked)) {
    user.badges.unlocked = [];
  }

  if (!Array.isArray(user.badges.equipped)) {
    user.badges.equipped = [];
  }

  const createdAt =
    typeof user.createdAt === "number"
      ? user.createdAt
      : Date.parse(user.createdAt);

  const accountAge = Number.isFinite(createdAt)
    ? Math.max(0, Math.floor((Date.now() - createdAt) / 86400000))
    : 0;

  const stats = user.stats;
  const playedGames = new Set(stats.playedGames || []);

  const values = {
    games_played: Number(stats.gamesPlayed || 0),
    games_unique: playedGames.size,
    play_time: Number(stats.totalPlaytime || 0),
    days: Number(stats.daysActive || 0),
    account_age: accountAge,
    games_launched: Number(stats.gamesLaunched || 0),
  };

  const newlyUnlocked = [];

  for (const badge of badgeDefinitions) {
    if (!badge.info || badge.id === undefined) continue;

    if (user.badges.unlocked.includes(badge.id)) continue;

    const category = badge.info.category;
    let earned = false;

    if (category === "acc_created_before") {
      const cutoff = Number(badge.info.value);

      if (!Number.isFinite(cutoff)) continue;

      const timestamp = cutoff < 1000000000000 ? cutoff * 1000 : cutoff;

      earned = Number.isFinite(createdAt) && createdAt <= timestamp;
    } else if (category === "games_tags") {
      const tags = Array.isArray(badge.info.value)
        ? badge.info.value
        : [badge.info.value];

      const requiredCount = Number(badge.info.count || 1);

      if (
        !tags.length ||
        !tags.every((tag) => typeof tag === "string") ||
        !Number.isFinite(requiredCount) ||
        requiredCount < 1
      ) {
        continue;
      }

      const wantedTags = new Set(tags.map((tag) => tag.toLowerCase()));

      const matchingGames = gameDefinitions.filter((game) => {
        const gameKey = game.slug || game.url;

        if (!playedGames.has(gameKey)) return false;

        if (!Array.isArray(game.tags)) return false;

        return game.tags.some((tag) =>
          wantedTags.has(String(tag).toLowerCase()),
        );
      });

      earned = matchingGames.length >= requiredCount;
    } else if (Object.prototype.hasOwnProperty.call(values, category)) {
      const requiredValue = Number(badge.info.value);

      if (!Number.isFinite(requiredValue)) continue;

      earned = values[category] >= requiredValue;
    }

    if (earned) {
      user.badges.unlocked.push(badge.id);
      newlyUnlocked.push(badge);
    }
  }

  return newlyUnlocked;
}

function getTodayDate() {
  const now = new Date();

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function getDateDifference(date1, date2) {
  const first = new Date(`${date1}T00:00:00Z`);
  const second = new Date(`${date2}T00:00:00Z`);

  if (Number.isNaN(first.getTime()) || Number.isNaN(second.getTime())) {
    return Infinity;
  }

  return Math.round((second.getTime() - first.getTime()) / 86400000);
}

function updateDailyStreak(user) {
  if (!user) return [];

  const today = getTodayDate();

  if (user.lastActiveDate !== today) {
    if (!user.lastActiveDate) {
      user.streak = 1;
    } else {
      const difference = getDateDifference(user.lastActiveDate, today);

      user.streak = difference === 1 ? (user.streak || 0) + 1 : 1;
    }

    user.lastActiveDate = today;

    user.stats ||= {};
    user.stats.daysActive = (user.stats.daysActive || 0) + 1;
  }

  const newBadges = updateBadges(user);

  saveUsers();

  return newBadges;
}

function getAuthenticatedUser(req) {
  const authorization = req.headers.authorization;

  if (
    typeof authorization !== "string" ||
    !authorization.startsWith("Bearer ")
  ) {
    return null;
  }

  try {
    const token = authorization.slice(7);
    const decoded = jwt.verify(token, JWT_SECRET);

    return usersDB[decoded.username.toLowerCase()] || null;
  } catch {
    return null;
  }
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk.toString();

      if (body.length > 10000) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });

    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });

    req.on("error", reject);
  });
}

function sendJSON(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });

  res.end(JSON.stringify(data));
}

function recordGameLaunch(user, gameKey) {
  if (!user) return [];

  user.stats ||= {};
  user.stats.playedGames ||= [];

  user.stats.gamesLaunched = (user.stats.gamesLaunched || 0) + 1;

  if (!user.stats.playedGames.includes(gameKey)) {
    user.stats.playedGames.push(gameKey);

    user.stats.gamesPlayed = user.stats.playedGames.length;
  }

  return updateBadges(user);
}

function recordPlaytime(user, seconds) {
  if (!user) return [];

  user.stats ||= {};

  user.stats.totalPlaytime = (user.stats.totalPlaytime || 0) + seconds;

  return updateBadges(user);
}

function recordRoomJoined(user) {
  if (!user) return [];

  user.stats ||= {};

  user.stats.roomsJoined = (user.stats.roomsJoined || 0) + 1;

  return updateBadges(user);
}

const server = http.createServer(async (req, res) => {
  let cleanUrl;

  try {
    cleanUrl = decodeURIComponent(req.url.split("?")[0]);
  } catch {
    return sendJSON(res, 400, {
      error: "Invalid URL",
    });
  }

  if (req.method === "GET" && cleanUrl === "/api/play-count") {
    return sendJSON(res, 200, playCounts);
  }

  if (req.method === "POST" && cleanUrl === "/api/play-count") {
    try {
      const { gameKey } = await parseJsonBody(req);

      if (
        typeof gameKey !== "string" ||
        !gameKey.trim() ||
        gameKey.length > 300
      ) {
        return sendJSON(res, 400, {
          error: "Invalid game key",
        });
      }

      const key = gameKey.trim();

      playCounts[key] = (playCounts[key] || 0) + 1;

      savePlayCounts();

      const user = getAuthenticatedUser(req);
      const newBadges = user ? recordGameLaunch(user, key) : [];

      if (user) saveUsers();

      return sendJSON(res, 200, {
        gameKey: key,
        plays: playCounts[key],
        counts: playCounts,
        newBadges,
      });
    } catch (error) {
      console.error("Play count error:", error);

      return sendJSON(res, 500, {
        error: "Could not update play count",
      });
    }
  }

  if (req.method === "POST" && cleanUrl === "/api/stats/playtime") {
    try {
      const user = getAuthenticatedUser(req);

      if (!user) {
        return sendJSON(res, 401, {
          error: "Authentication required",
        });
      }

      const { seconds } = await parseJsonBody(req);

      if (
        typeof seconds !== "number" ||
        !Number.isFinite(seconds) ||
        seconds <= 0 ||
        seconds > 300
      ) {
        return sendJSON(res, 400, {
          error: "Invalid playtime",
        });
      }

      const newBadges = recordPlaytime(user, seconds);

      saveUsers();

      return sendJSON(res, 200, {
        totalPlaytime: user.stats.totalPlaytime,
        newBadges,
      });
    } catch (error) {
      console.error("Playtime error:", error);

      return sendJSON(res, 500, {
        error: "Could not update playtime",
      });
    }
  }

  if (req.method === "POST" && cleanUrl === "/api/register") {
    try {
      const { username, password } = await parseJsonBody(req);

      if (typeof username !== "string" || typeof password !== "string") {
        return sendJSON(res, 400, {
          error: "Username and password required",
        });
      }

      const cleanName = username.trim();

      if (
        cleanName.length < 3 ||
        cleanName.length > 25 ||
        !/^[a-zA-Z0-9_]+$/.test(cleanName)
      ) {
        return sendJSON(res, 400, {
          error:
            "Username must be 3-25 characters and contain only letters, numbers, and underscores",
        });
      }

      if (password.length < 8 || password.length > 128) {
        return sendJSON(res, 400, {
          error: "Password must be 8-128 characters",
        });
      }

      const userKey = cleanName.toLowerCase();

      if (usersDB[userKey]) {
        return sendJSON(res, 409, {
          error: "Username already taken",
        });
      }

      const hashedPassword = await bcrypt.hash(password, 10);

      usersDB[userKey] = {
        username: cleanName,
        password: hashedPassword,
        createdAt: Date.now(),
        streak: 0,
        lastActiveDate: null,
        stats: {
          totalPlaytime: 0,
          gamesPlayed: 0,
          daysActive: 0,
          gamesLaunched: 0,
          roomsJoined: 0,
          playedGames: [],
        },
        badges: {
          unlocked: [],
          equipped: [],
        },
        tokens: 0,
      };

      const newBadges = updateBadges(usersDB[userKey]);

      saveUsers();

      return sendJSON(res, 201, {
        message: "Registered successfully",
        badges: usersDB[userKey].badges.unlocked,
        newBadges,
      });
    } catch (error) {
      console.error("Registration error:", error);

      return sendJSON(res, 400, {
        error: "Registration failed",
      });
    }
  }

  if (req.method === "POST" && cleanUrl === "/api/login") {
    try {
      const { username, password } = await parseJsonBody(req);

      if (typeof username !== "string" || typeof password !== "string") {
        return sendJSON(res, 400, {
          error: "Username and password required",
        });
      }

      const user = usersDB[username.trim().toLowerCase()];

      if (!user || !(await bcrypt.compare(password, user.password))) {
        return sendJSON(res, 401, {
          error: "Invalid credentials",
        });
      }

      const newBadges = updateDailyStreak(user);

      const token = jwt.sign({ username: user.username }, JWT_SECRET, {
        expiresIn: "24h",
      });

      return sendJSON(res, 200, {
        token,
        username: user.username,
        streak: user.streak,
        badges: user.badges.unlocked,
        newBadges,
      });
    } catch (error) {
      console.error("Login error:", error);

      return sendJSON(res, 400, {
        error: "Login failed",
      });
    }
  }

  if (req.method === "GET" && cleanUrl === "/api/badges") {
    return sendJSON(res, 200, badgeDefinitions);
  }

  if (req.method === "GET" && cleanUrl === "/api/profile") {
    const user = getAuthenticatedUser(req);

    if (!user) {
      return sendJSON(res, 401, {
        error: "Authentication required",
      });
    }

    updateBadges(user);
    saveUsers();

    return sendJSON(res, 200, {
      username: user.username,
      createdAt: user.createdAt || null,
      streak: user.streak,
      stats: user.stats,
      badges: user.badges,
    });
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJSON(res, 405, {
      error: "Method not allowed",
    });
  }

  const requestedFile =
    cleanUrl === "/" ? "chat.html" : cleanUrl.replace(/^\/+/, "");

  const filePath = path.resolve(MAIN_DIR, requestedFile);

  if (filePath !== MAIN_DIR && !filePath.startsWith(MAIN_DIR + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  const mimeTypes = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
  };

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404);
      return res.end("File not found");
    }

    res.writeHead(200, {
      "Content-Type":
        mimeTypes[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream",
    });

    if (req.method === "HEAD") {
      return res.end();
    }

    res.end(content);
  });
});

const wss = new WebSocket.Server({
  server,
  maxPayload: 10000,
});

function broadcast(data) {
  const message = JSON.stringify(data);

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

function getPlayers() {
  return Object.values(players).map((player) => ({
    id: player.id,
    username: player.username,
    connected: player.connected,
    isGuest: player.isGuest,
  }));
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get("token");

  let authenticatedUser = null;
  let account = null;
  let newBadges = [];

  if (token) {
    try {
      authenticatedUser = jwt.verify(token, JWT_SECRET);
    } catch {
      ws.close(4001, "Invalid or expired token");
      return;
    }

    account = usersDB[authenticatedUser.username.toLowerCase()];

    if (!account) {
      ws.close(4001, "Account not found");
      return;
    }

    newBadges = updateDailyStreak(account);
  }

  const playerId = Math.random().toString(36).substring(2, 9);

  const isGuest = !authenticatedUser;

  const username = isGuest ? `Guest_${playerId}` : account.username;

  players[playerId] = {
    id: playerId,
    username,
    ws,
    connected: true,
    isGuest,
    score: account ? account.savedScore || 0 : 0,
  };

  const player = players[playerId];

  console.log(`Player connected: ${playerId} (${username})`);

  ws.send(
    JSON.stringify({
      type: "init",
      id: player.id,
      username: player.username,
      score: player.score,
      streak: account ? account.streak : 0,
      lastActiveDate: account ? account.lastActiveDate : null,
      badges: account ? account.badges.unlocked : [],
      newBadges,
    }),
  );

  ws.send(
    JSON.stringify({
      type: "history",
      messages: chatHistory,
    }),
  );

  ws.on("message", (message) => {
    try {
      const data = JSON.parse(message.toString());

      if (!data || typeof data.type !== "string") {
        return;
      }

      switch (data.type) {
        case "chat": {
          if (typeof data.text !== "string") return;

          const text = data.text.trim().slice(0, 500);

          if (!text) return;

          const chatMessage = {
            type: "chat",
            id: player.id,
            username: player.username,
            text,
            timestamp: Date.now(),
          };

          chatHistory.push(chatMessage);

          if (chatHistory.length > MAX_MESSAGES) {
            chatHistory.shift();
          }

          broadcast(chatMessage);

          console.log(`[CHAT] ${player.username}: ${text}`);

          break;
        }

        case "draw": {
          break;
        }

        case "action": {
          break;
        }

        default:
          console.log("Unknown message type:", data.type);
      }
    } catch (error) {
      console.error("Invalid WebSocket message:", error);
    }
  });

  ws.on("close", () => {
    console.log(`Player disconnected: ${playerId}`);

    const disconnectedPlayer = players[playerId];

    if (disconnectedPlayer && !disconnectedPlayer.isGuest) {
      const user = usersDB[disconnectedPlayer.username.toLowerCase()];

      if (user) {
        user.savedScore = disconnectedPlayer.score;

        try {
          saveUsers();
        } catch (error) {
          console.error("Could not save user:", error);
        }
      }
    }

    delete players[playerId];
  });

  ws.on("error", (error) => {
    console.error(`Player ${playerId} error:`, error);
  });
});

setInterval(() => {
  broadcast({
    type: "state",
    players: getPlayers(),
  });
}, 1000 / TICK_RATE);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Loaded ${Object.keys(usersDB).length} accounts`);
  console.log(`Loaded ${Object.keys(playCounts).length} game play counters`);
  console.log(`Loaded ${badgeDefinitions.length} badges`);
});

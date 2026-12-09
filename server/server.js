
require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

// =====================================================
// CONFIGURATION
// =====================================================

const PORT = Number(process.env.PORT) || 8080;

const JWT_SECRET =
  process.env.JWT_SECRET || "change-this-to-a-long-random-secret";

const MAX_MESSAGES = 100;
const TICK_RATE = 30;

const DB_FILE = path.join(__dirname, "db.json");
const PLAY_COUNTS_FILE = path.join(__dirname, "play-counts.json");
const BADGES_FILE = path.join(__dirname, "badges.json");

const MAIN_DIR = path.resolve(__dirname, "..", "main");
const GAMES_FILE = path.join(MAIN_DIR, "games.json");

// gmshelf configuration
const CDN_BASE = "https://cdn.jsdelivr.net/gh/";
const GMSHELF_USER = process.env.GMSHELF_GITHUB_USER || "";
const GMSHELF_BRANCH = process.env.GMSHELF_BRANCH || "main";

const GMSHELF_REPOS = [
  "seraph",
  "truffled",
  "ugs",
  "ckv"
];

// =====================================================
// DATABASE HELPERS
// =====================================================

function readJSON(file, fallback) {
  try {
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(fallback, null, 2));
    }

    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Could not load ${path.basename(file)}:`, error);
    return fallback;
  }
}

function writeJSON(file, data) {
  const temporaryFile = file + ".tmp";

  fs.writeFileSync(
    temporaryFile,
    JSON.stringify(data, null, 2),
    "utf8"
  );

  fs.renameSync(temporaryFile, file);
}

let usersDB = readJSON(DB_FILE, {});
let playCounts = readJSON(PLAY_COUNTS_FILE, {});
let badgeDefinitions = readJSON(BADGES_FILE, []);
let gameDefinitions = readJSON(GAMES_FILE, []);

if (!Array.isArray(badgeDefinitions)) {
  badgeDefinitions = [];
}

if (!Array.isArray(gameDefinitions)) {
  gameDefinitions = [];
}

if (!usersDB || typeof usersDB !== "object" || Array.isArray(usersDB)) {
  usersDB = {};
}

if (!playCounts || typeof playCounts !== "object" || Array.isArray(playCounts)) {
  playCounts = {};
}

function saveUsers() {
  writeJSON(DB_FILE, usersDB);
}

function savePlayCounts() {
  writeJSON(PLAY_COUNTS_FILE, playCounts);
}

// =====================================================
// USER DATABASE MIGRATION
// =====================================================

function normalizeUser(user) {
  if (!user || typeof user !== "object") return;

  user.streak = Number(user.streak) || 0;
  user.lastActiveDate ??= null;

  user.stats ||= {};

  user.stats.totalPlaytime ??= 0;
  user.stats.gamesPlayed ??= 0;
  user.stats.daysActive ??= 0;
  user.stats.gamesLaunched ??= 0;
  user.stats.roomsJoined ??= 0;
  user.stats.tokens ??= 0;

  if (!Array.isArray(user.stats.playedGames)) {
    user.stats.playedGames = [];
  }

  user.badges ||= {};

  if (!Array.isArray(user.badges.unlocked)) {
    user.badges.unlocked = [];
  }

  if (!Array.isArray(user.badges.equipped)) {
    user.badges.equipped = [];
  }
}

for (const user of Object.values(usersDB)) {
  normalizeUser(user);
}

saveUsers();

// =====================================================
// BADGES
// =====================================================

function updateBadges(user) {
  if (!user) return [];

  normalizeUser(user);

  const createdAt =
    typeof user.createdAt === "number"
      ? user.createdAt
      : Date.parse(user.createdAt);

  const accountAge = Number.isFinite(createdAt)
    ? Math.max(
        0,
        Math.floor((Date.now() - createdAt) / 86400000)
      )
    : 0;

  const stats = user.stats;
  const playedGames = new Set(stats.playedGames);

  const values = {
    games_played: Number(stats.gamesPlayed || 0),
    games_unique: playedGames.size,
    play_time: Number(stats.totalPlaytime || 0),
    days: Number(stats.daysActive || 0),
    account_age: accountAge,
    games_launched: Number(stats.gamesLaunched || 0),
    rooms_joined: Number(stats.roomsJoined || 0)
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

      const timestamp =
        cutoff < 1000000000000 ? cutoff * 1000 : cutoff;

      earned = Number.isFinite(createdAt) && createdAt <= timestamp;
    }

    else if (category === "games_tags") {
      const tags = Array.isArray(badge.info.value)
        ? badge.info.value
        : [badge.info.value];

      const requiredCount = Number(badge.info.count || 1);

      if (!tags.length || requiredCount < 1) continue;

      const wantedTags = new Set(
        tags.map(tag => String(tag).toLowerCase())
      );

      const matchingGames = gameDefinitions.filter(game => {
        const key = game.slug || game.url;

        if (!playedGames.has(key)) return false;
        if (!Array.isArray(game.tags)) return false;

        return game.tags.some(tag =>
          wantedTags.has(String(tag).toLowerCase())
        );
      });

      earned = matchingGames.length >= requiredCount;
    }

    else if (Object.prototype.hasOwnProperty.call(values, category)) {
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

// =====================================================
// DAILY STREAKS
// =====================================================

function getTodayDate() {
  const now = new Date();

  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
}

function getDateDifference(date1, date2) {
  const first = new Date(`${date1}T00:00:00Z`);
  const second = new Date(`${date2}T00:00:00Z`);

  if (
    Number.isNaN(first.getTime()) ||
    Number.isNaN(second.getTime())
  ) {
    return Infinity;
  }

  return Math.round(
    (second.getTime() - first.getTime()) / 86400000
  );
}

function updateDailyStreak(user) {
  if (!user) return [];

  normalizeUser(user);

  const today = getTodayDate();

  if (user.lastActiveDate !== today) {
    if (!user.lastActiveDate) {
      user.streak = 1;
    } else {
      const difference = getDateDifference(
        user.lastActiveDate,
        today
      );

      user.streak =
        difference === 1 ? user.streak + 1 : 1;
    }

    user.lastActiveDate = today;
    user.stats.daysActive++;
  }

  const newBadges = updateBadges(user);

  saveUsers();

  return newBadges;
}

// =====================================================
// AUTHENTICATION
// =====================================================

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

    return usersDB[String(decoded.username).toLowerCase()] || null;
  } catch {
    return null;
  }
}

// =====================================================
// REQUEST HELPERS
// =====================================================

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", chunk => {
      body += chunk.toString();

      if (body.length > 10000) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });

    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });

    req.on("error", reject);
  });
}

function sendJSON(res, status, data) {
  if (res.headersSent) return;

  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });

  res.end(JSON.stringify(data));
}

// =====================================================
// GAME STATISTICS
// =====================================================

function recordGameLaunch(user, gameKey) {
  if (!user) return [];

  normalizeUser(user);

  user.stats.gamesLaunched++;

  if (!user.stats.playedGames.includes(gameKey)) {
    user.stats.playedGames.push(gameKey);
    user.stats.gamesPlayed = user.stats.playedGames.length;
  }

  return updateBadges(user);
}

function recordPlaytime(user, seconds) {
  if (!user) return [];

  normalizeUser(user);

  user.stats.totalPlaytime += seconds;

  return updateBadges(user);
}

function recordRoomJoined(user) {
  if (!user) return [];

  normalizeUser(user);

  user.stats.roomsJoined++;

  return updateBadges(user);
}

// =====================================================
// GMSHELF HELPERS
// =====================================================

function getRepoURL(repo) {
  if (!GMSHELF_REPOS.includes(repo)) {
    throw new Error("Invalid gmshelf repository");
  }

  if (!GMSHELF_USER) {
    throw new Error("GMSHELF_GITHUB_USER is not configured");
  }

  return `${CDN_BASE}${GMSHELF_USER}/${repo}@${GMSHELF_BRANCH}/`;
}

function cleanGamePath(gamePath) {
  if (typeof gamePath !== "string") return null;

  const clean = gamePath.replace(/\\/g, "/").replace(/^\/+/, "");

  if (
    !clean ||
    clean.length > 500 ||
    clean.includes("..") ||
    clean.includes("?") ||
    clean.includes("#") ||
    clean.startsWith("http") ||
    clean.includes("\0")
  ) {
    return null;
  }

  return clean;
}

function getGameFileURL(repo, gamePath) {
  const base = getRepoURL(repo);
  const clean = cleanGamePath(gamePath);

  if (!clean) {
    throw new Error("Invalid game path");
  }

  const encodedPath = clean
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/");

  return base + encodedPath;
}

async function fetchCDN(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: {
      "User-Agent": "Maple-Games-Server"
    }
  });

  if (!response.ok) {
    throw new Error(`CDN returned HTTP ${response.status}`);
  }

  return response;
}

// =====================================================
// MAIN HTTP SERVER
// =====================================================

const server = http.createServer(async (req, res) => {
  let url;

  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    return sendJSON(res, 400, { error: "Invalid URL" });
  }

  const route = url.pathname;

  // ---------------------------------------------------
  // GMSHELF: GAME CATALOG
  // GET /api/games?repo=seraph
  // ---------------------------------------------------

  if (route === "/api/games" && req.method === "GET") {
    const repo = url.searchParams.get("repo") || "seraph";

    try {
      const catalogURL = getGameFileURL(repo, `${repo}.json`);
      const response = await fetchCDN(catalogURL);
      const data = await response.json();

      const rawList = Array.isArray(data)
        ? data
        : Array.isArray(data.games)
          ? data.games
          : Object.values(data);

      const games = rawList
        .filter(game =>
          game &&
          typeof game === "object" &&
          typeof game.url === "string"
        )
        .map((game, index) => {
          const cleanPath = cleanGamePath(game.url);

          if (!cleanPath) return null;

          const runUrl =
            `/api/run?repo=${encodeURIComponent(repo)}` +
            `&path=${encodeURIComponent(cleanPath)}`;

          let img = null;

          if (typeof game.img === "string") {
            const cleanImagePath = cleanGamePath(game.img);

            if (cleanImagePath) {
              img = getGameFileURL(repo, cleanImagePath);
            }
          }

          return {
            id: index,
            name:
              typeof game.name === "string"
                ? game.name
                : `Game ${index + 1}`,
            repo,
            path: cleanPath,
            cdnUrl: getGameFileURL(repo, cleanPath),
            runUrl,
            img
          };
        })
        .filter(Boolean);

      return sendJSON(res, 200, {
        repo,
        count: games.length,
        games
      });

    } catch (error) {
      console.error("gmshelf catalog error:", error);

      return sendJSON(res, 500, {
        error: "Failed to fetch gmshelf catalog",
        details: error.message
      });
    }
  }

  // ---------------------------------------------------
  // GMSHELF: RUN GAME
  // GET /api/run?repo=seraph&path=games/example/index.html
  // ---------------------------------------------------

  if (route === "/api/run" && req.method === "GET") {
    const repo = url.searchParams.get("repo");
    const gamePath = url.searchParams.get("path");

    try {
      const gameURL = getGameFileURL(repo, gamePath);

      if (!gamePath.toLowerCase().endsWith(".html")) {
        return sendJSON(res, 400, {
          error: "Only HTML game files can be launched"
        });
      }

      const response = await fetchCDN(gameURL);
      let html = await response.text();

      const baseURL = gameURL.substring(
        0,
        gameURL.lastIndexOf("/") + 1
      );

      const baseTag = `<base href="${baseURL}">`;

      if (/<head(?:\s[^>]*)?>/i.test(html)) {
        html = html.replace(
          /<head(?:\s[^>]*)?>/i,
          match => `${match}\n${baseTag}`
        );
      } else {
        html = `<!DOCTYPE html><html><head>${baseTag}</head><body>${html}</body></html>`;
      }

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      });

      return res.end(html);

    } catch (error) {
      console.error("gmshelf launch error:", error);

      return sendJSON(res, 500, {
        error: "Could not launch game",
        details: error.message
      });
    }
  }

  // ---------------------------------------------------
  // PLAY COUNTS
  // ---------------------------------------------------

  if (route === "/api/play-count" && req.method === "GET") {
    return sendJSON(res, 200, playCounts);
  }

  if (route === "/api/play-count" && req.method === "POST") {
    try {
      const { gameKey } = await parseJsonBody(req);

      if (
        typeof gameKey !== "string" ||
        !gameKey.trim() ||
        gameKey.length > 300
      ) {
        return sendJSON(res, 400, {
          error: "Invalid game key"
        });
      }

      const key = gameKey.trim();

      playCounts[key] = (Number(playCounts[key]) || 0) + 1;

      savePlayCounts();

      const user = getAuthenticatedUser(req);
      const newBadges = user
        ? recordGameLaunch(user, key)
        : [];

      if (user) saveUsers();

      return sendJSON(res, 200, {
        gameKey: key,
        plays: playCounts[key],
        counts: playCounts,
        newBadges
      });

    } catch (error) {
      console.error("Play count error:", error);

      return sendJSON(res, 500, {
        error: "Could not update play count"
      });
    }
  }

  // ---------------------------------------------------
  // PLAYTIME
  // ---------------------------------------------------

  if (route === "/api/stats/playtime" && req.method === "POST") {
    try {
      const user = getAuthenticatedUser(req);

      if (!user) {
        return sendJSON(res, 401, {
          error: "Authentication required"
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
          error: "Invalid playtime"
        });
      }

      const newBadges = recordPlaytime(user, seconds);

      saveUsers();

      return sendJSON(res, 200, {
        totalPlaytime: user.stats.totalPlaytime,
        newBadges
      });

    } catch (error) {
      console.error("Playtime error:", error);

      return sendJSON(res, 500, {
        error: "Could not update playtime"
      });
    }
  }

  // ---------------------------------------------------
  // REGISTER
  // ---------------------------------------------------

  if (route === "/api/register" && req.method === "POST") {
    try {
      const { username, password } = await parseJsonBody(req);

      if (
        typeof username !== "string" ||
        typeof password !== "string"
      ) {
        return sendJSON(res, 400, {
          error: "Username and password required"
        });
      }

      const cleanName = username.trim();

      if (
        cleanName.length < 3 ||
        cleanName.length > 25 ||
        !/^[a-zA-Z0-9_]+$/.test(cleanName)
      ) {
        return sendJSON(res, 400, {
          error: "Username must be 3-25 characters and contain only letters, numbers, and underscores"
        });
      }

      if (password.length < 8 || password.length > 128) {
        return sendJSON(res, 400, {
          error: "Password must be 8-128 characters"
        });
      }

      const userKey = cleanName.toLowerCase();

      if (usersDB[userKey]) {
        return sendJSON(res, 409, {
          error: "Username already taken"
        });
      }

      const hashedPassword = await bcrypt.hash(password, 10);

      const user = {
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
          tokens: 0,
          playedGames: []
        },
        badges: {
          unlocked: [],
          equipped: []
        },
        savedScore: 0
      };

      usersDB[userKey] = user;

      const newBadges = updateBadges(user);

      saveUsers();

      return sendJSON(res, 201, {
        message: "Registered successfully",
        badges: user.badges.unlocked,
        newBadges
      });

    } catch (error) {
      console.error("Registration error:", error);

      return sendJSON(res, 400, {
        error: "Registration failed"
      });
    }
  }

  // ---------------------------------------------------
  // LOGIN
  // ---------------------------------------------------

  if (route === "/api/login" && req.method === "POST") {
    try {
      const { username, password } = await parseJsonBody(req);

      if (
        typeof username !== "string" ||
        typeof password !== "string"
      ) {
        return sendJSON(res, 400, {
          error: "Username and password required"
        });
      }

      const user = usersDB[username.trim().toLowerCase()];

      if (!user || !(await bcrypt.compare(password, user.password))) {
        return sendJSON(res, 401, {
          error: "Invalid credentials"
        });
      }

      const newBadges = updateDailyStreak(user);

      const token = jwt.sign(
        { username: user.username },
        JWT_SECRET,
        { expiresIn: "24h" }
      );

      return sendJSON(res, 200, {
        token,
        username: user.username,
        streak: user.streak,
        badges: user.badges.unlocked,
        newBadges
      });

    } catch (error) {
      console.error("Login error:", error);

      return sendJSON(res, 400, {
        error: "Login failed"
      });
    }
  }

  // ---------------------------------------------------
  // BADGES
  // ---------------------------------------------------

  if (route === "/api/badges" && req.method === "GET") {
    return sendJSON(res, 200, badgeDefinitions);
  }

  // ---------------------------------------------------
  // PROFILE
  // ---------------------------------------------------

  if (route === "/api/profile" && req.method === "GET") {
    const user = getAuthenticatedUser(req);

    if (!user) {
      return sendJSON(res, 401, {
        error: "Authentication required"
      });
    }

    const newBadges = updateBadges(user);

    saveUsers();

    return sendJSON(res, 200, {
      username: user.username,
      createdAt: user.createdAt || null,
      streak: user.streak,
      stats: user.stats,
      badges: user.badges,
      newBadges
    });
  }

  // ---------------------------------------------------
  // METHOD VALIDATION
  // ---------------------------------------------------

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJSON(res, 405, {
      error: "Method not allowed"
    });
  }

  // ---------------------------------------------------
  // STATIC FILE SERVING
  // ---------------------------------------------------

  let requestedFile = route === "/"
    ? "chat.html"
    : route.replace(/^\/+/, "");

  try {
    requestedFile = decodeURIComponent(requestedFile);
  } catch {
    return sendJSON(res, 400, {
      error: "Invalid file path"
    });
  }

  const filePath = path.resolve(MAIN_DIR, requestedFile);

  if (
    filePath !== MAIN_DIR &&
    !filePath.startsWith(MAIN_DIR + path.sep)
  ) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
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
    ".ttf": "font/ttf"
  };

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404);
      return res.end("File not found");
    }

    const mime =
      mimeTypes[path.extname(filePath).toLowerCase()] ||
      "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff"
    });

    if (req.method === "HEAD") {
      return res.end();
    }

    const stream = fs.createReadStream(filePath);

    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }

      res.end("File read error");
    });

    stream.pipe(res);
  });
});

// =====================================================
// WEBSOCKET SERVER
// =====================================================

const wss = new WebSocket.Server({
  server,
  maxPayload: 10000
});

const chatHistory = [];
const players = {};

function broadcast(data) {
  const message = JSON.stringify(data);

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function getPlayers() {
  return Object.values(players).map(player => ({
    id: player.id,
    username: player.username,
    connected: player.connected,
    isGuest: player.isGuest
  }));
}

// =====================================================
// WEBSOCKET CONNECTIONS
// =====================================================

wss.on("connection", (ws, req) => {
  const url = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`
  );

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

    account =
      usersDB[String(authenticatedUser.username).toLowerCase()];

    if (!account) {
      ws.close(4001, "Account not found");
      return;
    }

    newBadges = updateDailyStreak(account);
  }

  const playerId = Math.random()
    .toString(36)
    .substring(2, 9);

  const isGuest = !authenticatedUser;

  const username = isGuest
    ? `Guest_${playerId}`
    : account.username;

  players[playerId] = {
    id: playerId,
    username,
    ws,
    connected: true,
    isGuest,
    score: account ? account.savedScore || 0 : 0
  };

  const player = players[playerId];

  console.log(`Player connected: ${playerId} (${username})`);

  ws.send(JSON.stringify({
    type: "init",
    id: player.id,
    username: player.username,
    score: player.score,
    streak: account ? account.streak : 0,
    lastActiveDate: account ? account.lastActiveDate : null,
    badges: account ? account.badges.unlocked : [],
    newBadges
  }));

  ws.send(JSON.stringify({
    type: "history",
    messages: chatHistory
  }));

  // ---------------------------------------------------
  // INCOMING MESSAGES
  // ---------------------------------------------------

  ws.on("message", message => {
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
            timestamp: Date.now()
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
          // Drawing functionality can be added here.
          break;
        }

        case "action": {
          // Multiplayer actions can be added here.
          break;
        }

        default: {
          console.log("Unknown WebSocket message:", data.type);
        }
      }

    } catch (error) {
      console.error("Invalid WebSocket message:", error);
    }
  });

  // ---------------------------------------------------
  // DISCONNECTION
  // ---------------------------------------------------

  ws.on("close", () => {
    console.log(`Player disconnected: ${playerId}`);

    const disconnectedPlayer = players[playerId];

    if (disconnectedPlayer && !disconnectedPlayer.isGuest) {
      const user =
        usersDB[disconnectedPlayer.username.toLowerCase()];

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

    broadcast({
      type: "state",
      players: getPlayers()
    });
  });

  ws.on("error", error => {
    console.error(`Player ${playerId} error:`, error);
  });
});

// =====================================================
// PLAYER STATE BROADCAST
// =====================================================

setInterval(() => {
  broadcast({
    type: "state",
    players: getPlayers()
  });
}, 1000 / TICK_RATE);

// =====================================================
// START SERVER
// =====================================================

server.listen(PORT, "0.0.0.0", () => {
  console.log("");
  console.log("==================================");
  console.log("       MAPLE SERVER ONLINE");
  console.log("==================================");
  console.log(`Website: http://localhost:${PORT}`);
  console.log(`Accounts: ${Object.keys(usersDB).length}`);
  console.log(`Game counters: ${Object.keys(playCounts).length}`);
  console.log(`Badges: ${badgeDefinitions.length}`);
  console.log(`Games: ${gameDefinitions.length}`);
  console.log(`WebSocket: Enabled`);
  console.log(`gmshelf: ${GMSHELF_USER ? "Configured" : "Not configured"}`);
  console.log("==================================");
  console.log("");
});

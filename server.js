const express = require("express");
const mqtt = require("mqtt");
const path = require("path");
const fs = require("fs");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const MQTT_URL = process.env.MQTT_URL || "mqtt://broker.emqx.io:1883";
const MQTT_TOPIC_BASE = process.env.MQTT_TOPIC_BASE || "smartfarm/lab31/esp32-a7c91f";
const TELEMETRY_TOPIC = `${MQTT_TOPIC_BASE}/telemetry`;
const COMMAND_TOPIC = `${MQTT_TOPIC_BASE}/command`;
const DB_DIR = process.env.DB_DIR || path.join(__dirname, "data");
fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(path.join(DB_DIR, "smartfarm.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','user')) DEFAULT 'user',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS boards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    topic_base TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expire INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expire);
  CREATE TABLE IF NOT EXISTS ads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id INTEGER NOT NULL UNIQUE REFERENCES boards(id) ON DELETE CASCADE,
    content TEXT NOT NULL DEFAULT 'WELCOME TO SMART FARM',
    speed_ms INTEGER NOT NULL DEFAULT 40,
    text_size INTEGER NOT NULL DEFAULT 2,
    brightness INTEGER NOT NULL DEFAULT 100,
    scroll INTEGER NOT NULL DEFAULT 1,
    is_on INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const userCount = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
if (userCount === 0) {
  const insertUser = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)`);
  const adminId = insertUser.run("admin", "Quản trị viên", bcrypt.hashSync("Admin@12345", 10), "admin").lastInsertRowid;
  const demoId = insertUser.run("demo", "Người dùng thử", bcrypt.hashSync("Demo@12345", 10), "user").lastInsertRowid;
  const boardId = db.prepare(`INSERT INTO boards (board_key, name, owner_user_id, topic_base) VALUES (?, ?, ?, ?)`)
    .run("FARM-AD-01", "Bảng quảng cáo OLED 0x3D", demoId, MQTT_TOPIC_BASE).lastInsertRowid;
  db.prepare(`INSERT INTO ads (board_id, content) VALUES (?, ?)`)
    .run(boardId, "WELCOME TO SMART FARM - LAB 3.2");
}

// Luu session trong cung SQLite file de session khong mat khi service restart.
class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.db = database;
    this.readStmt = database.prepare("SELECT sess, expire FROM sessions WHERE sid = ?");
    this.writeStmt = database.prepare(`INSERT INTO sessions (sid, sess, expire) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire`);
    this.deleteStmt = database.prepare("DELETE FROM sessions WHERE sid = ?");
    this.touchStmt = database.prepare("UPDATE sessions SET expire = ? WHERE sid = ?");
    database.prepare("DELETE FROM sessions WHERE expire <= ?").run(Date.now());
  }
  get(sid, callback) {
    try {
      const row = this.readStmt.get(sid);
      if (!row) return callback(null, null);
      if (row.expire <= Date.now()) {
        this.deleteStmt.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) { callback(error); }
  }
  set(sid, sess, callback) {
    try {
      let expire = Date.now() + (Number(sess.cookie?.originalMaxAge) || 8 * 60 * 60 * 1000);
      if (sess.cookie?.expires) {
        const parsed = new Date(sess.cookie.expires).getTime();
        if (Number.isFinite(parsed)) expire = parsed;
      }
      this.writeStmt.run(sid, JSON.stringify(sess), expire);
      if (callback) callback(null);
    } catch (error) { if (callback) callback(error); }
  }
  destroy(sid, callback) {
    try { this.deleteStmt.run(sid); if (callback) callback(null); }
    catch (error) { if (callback) callback(error); }
  }
  touch(sid, sess, callback) {
    try {
      let expire = Date.now() + (Number(sess.cookie?.originalMaxAge) || 8 * 60 * 60 * 1000);
      if (sess.cookie?.expires) {
        const parsed = new Date(sess.cookie.expires).getTime();
        if (Number.isFinite(parsed)) expire = parsed;
      }
      this.touchStmt.run(expire, sid);
      if (callback) callback(null);
    } catch (error) { if (callback) callback(error); }
  }
}

const SESSION_SECRET = process.env.SESSION_SECRET || "local-development-secret-change-before-deploy";
if (process.env.NODE_ENV === "production" && SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET phải có ít nhất 32 ký tự khi chạy production.");
}
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);

app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(session({
  store: new SQLiteSessionStore(db),
  name: "smartfarm.sid",
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));

let latest = {
  temperature: null, humidity: null, soil: null, light: null, water_distance: null,
  pump: false, fan: false, lightOn: false, autoMode: true,
  ad_current_content: null, ad_current_on: null,
  lastSeen: null, brokerConnected: false
};
const history = [];
const MAX_HISTORY = 180;
const loginAttempts = new Map();
let adSyncPending = true;

const mqttClient = mqtt.connect(MQTT_URL, {
  clientId: `smartfarm-web-${Math.random().toString(16).slice(2, 10)}`,
  clean: true,
  connectTimeout: 10000,
  reconnectPeriod: 3000
});

function publicUser(user) {
  return user ? { id: user.id, username: user.username, displayName: user.display_name, role: user.role } : null;
}
function currentUser(req) {
  if (!req.session.user) return null;
  return db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").get(req.session.user.id) || null;
}
function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ ok: false, message: "Vui lòng đăng nhập lại." });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  if (req.user.role !== "admin") return res.status(403).json({ ok: false, message: "Chức năng chỉ dành cho Admin." });
  next();
}
function safeNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function isEspOnline() {
  return !!latest.lastSeen && Date.now() - new Date(latest.lastSeen).getTime() < 20000;
}
function getBoardForUser(boardId, user) {
  const board = db.prepare(`
    SELECT b.*, u.username AS owner_username, u.display_name AS owner_name
    FROM boards b LEFT JOIN users u ON u.id = b.owner_user_id WHERE b.id = ?
  `).get(boardId);
  if (!board) return null;
  if (user.role !== "admin" && board.owner_user_id !== user.id) return null;
  return board;
}
function getAdForBoard(boardId) {
  return db.prepare("SELECT * FROM ads WHERE board_id = ?").get(boardId);
}
function adPayload(ad, board) {
  return {
    type: "ad",
    boardId: board.board_key,
    content: ad.content,
    speedMs: ad.speed_ms,
    textSize: ad.text_size,
    brightness: ad.brightness,
    scroll: !!ad.scroll,
    on: !!ad.is_on
  };
}
function publishCommand(command) {
  return new Promise((resolve, reject) => {
    if (!mqttClient.connected) return reject(new Error("Website chưa kết nối MQTT broker."));
    mqttClient.publish(COMMAND_TOPIC, JSON.stringify(command), { qos: 0, retain: false }, (err) => {
      if (err) reject(err); else resolve();
    });
  });
}
async function syncSavedAdvertisements() {
  const rows = db.prepare(`SELECT a.*, b.* FROM ads a JOIN boards b ON b.id = a.board_id`).all();
  for (const row of rows) {
    try {
      await publishCommand({
        type: "ad", boardId: row.board_key, content: row.content,
        speedMs: row.speed_ms, textSize: row.text_size,
        brightness: row.brightness, scroll: !!row.scroll, on: !!row.is_on
      });
    } catch (err) {
      console.error("Chưa đồng bộ được quảng cáo:", err.message);
      return;
    }
  }
  adSyncPending = false;
}

mqttClient.on("connect", () => {
  latest.brokerConnected = true;
  console.log("Đã kết nối MQTT:", MQTT_URL);
  mqttClient.subscribe(TELEMETRY_TOPIC, (err) => {
    if (err) console.error("Subscribe telemetry lỗi:", err.message);
    else console.log("Đang nhận:", TELEMETRY_TOPIC);
  });
  adSyncPending = true;
});
mqttClient.on("reconnect", () => console.log("Đang kết nối lại MQTT..."));
mqttClient.on("close", () => { latest.brokerConnected = false; });
mqttClient.on("error", (err) => { latest.brokerConnected = false; console.error("MQTT:", err.message); });
mqttClient.on("message", async (topic, payload) => {
  if (topic !== TELEMETRY_TOPIC) return;
  try {
    const data = JSON.parse(payload.toString());
    const seen = new Date().toISOString();
    latest = {
      ...latest,
      temperature: safeNumber(data.temperature), humidity: safeNumber(data.humidity),
      soil: safeNumber(data.soil), light: safeNumber(data.light),
      water_distance: safeNumber(data.water_distance),
      pump: typeof data.pump === "boolean" ? data.pump : latest.pump,
      fan: typeof data.fan === "boolean" ? data.fan : latest.fan,
      lightOn: typeof data.lightOn === "boolean" ? data.lightOn : latest.lightOn,
      autoMode: typeof data.autoMode === "boolean" ? data.autoMode : latest.autoMode,
      ad_current_content: typeof data.ad_current_content === "string" ? data.ad_current_content : latest.ad_current_content,
      ad_current_on: typeof data.ad_current_on === "boolean" ? data.ad_current_on : latest.ad_current_on,
      lastSeen: seen,
      brokerConnected: true
    };
    history.push({ time: seen, temperature: latest.temperature, humidity: latest.humidity, soil: latest.soil, light: latest.light });
    if (history.length > MAX_HISTORY) history.shift();
    if (adSyncPending) await syncSavedAdvertisements();
  } catch (err) {
    console.error("Telemetry không hợp lệ:", err.message);
  }
});

// Auth
app.get("/api/auth/me", (req, res) => {
  const user = currentUser(req);
  if (!user) return res.json({ authenticated: false });
  res.json({ authenticated: true, user: publicUser(user) });
});
app.post("/api/auth/login", async (req, res) => {
  const ip = req.ip || "unknown";
  const attempt = loginAttempts.get(ip) || { count: 0, since: Date.now() };
  if (Date.now() - attempt.since > 15 * 60 * 1000) { attempt.count = 0; attempt.since = Date.now(); }
  if (attempt.count >= 10) return res.status(429).json({ ok: false, message: "Bạn đã thử đăng nhập quá nhiều lần. Hãy chờ 15 phút." });
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    attempt.count += 1; loginAttempts.set(ip, attempt);
    return res.status(401).json({ ok: false, message: "Tên đăng nhập hoặc mật khẩu không đúng." });
  }
  loginAttempts.delete(ip);
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ ok: false, message: "Không tạo được phiên đăng nhập." });
    req.session.user = { id: user.id };
    res.json({ ok: true, user: publicUser(user) });
  });
});
app.post("/api/auth/logout", requireAuth, (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
app.post("/api/auth/change-password", requireAuth, (req, res) => {
  const oldPassword = String(req.body?.oldPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  if (!bcrypt.compareSync(oldPassword, req.user.password_hash)) return res.status(400).json({ ok: false, message: "Mật khẩu hiện tại không đúng." });
  if (newPassword.length < 8) return res.status(400).json({ ok: false, message: "Mật khẩu mới cần ít nhất 8 ký tự." });
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(newPassword, 10), req.user.id);
  res.json({ ok: true, message: "Đã đổi mật khẩu." });
});

// Smart farm APIs
app.get("/api/state", requireAuth, (req, res) => {
  res.json({ ...latest, esp32Online: isEspOnline(), mqttConnected: mqttClient.connected });
});
app.get("/api/history", requireAuth, (req, res) => res.json(history));
app.post("/api/control", requireAuth, requireAdmin, async (req, res) => {
  const { type, device, value } = req.body || {};
  let command;
  if (type === "mode" && ["AUTO", "MANUAL"].includes(value)) command = { type: "mode", value };
  else if (type === "device" && ["pump", "fan", "light"].includes(device) && typeof value === "boolean") command = { type: "device", device, value };
  else return res.status(400).json({ ok: false, message: "Lệnh điều khiển không hợp lệ." });
  try { await publishCommand(command); res.json({ ok: true, sent: command }); }
  catch (err) { res.status(503).json({ ok: false, message: err.message }); }
});

// Advertisement APIs
app.get("/api/ads", requireAuth, (req, res) => {
  const sql = `SELECT b.id, b.board_key, b.name, b.owner_user_id,
    u.username AS owner_username, u.display_name AS owner_name,
    a.content, a.speed_ms, a.text_size, a.brightness, a.scroll, a.is_on, a.updated_at
    FROM boards b LEFT JOIN users u ON u.id = b.owner_user_id
    LEFT JOIN ads a ON a.board_id = b.id ${req.user.role === "admin" ? "" : "WHERE b.owner_user_id = ?"}`;
  const rows = req.user.role === "admin" ? db.prepare(sql).all() : db.prepare(sql).all(req.user.id);
  res.json(rows);
});
app.post("/api/ads/:boardId/update", requireAuth, async (req, res) => {
  const board = getBoardForUser(Number(req.params.boardId), req.user);
  if (!board) return res.status(404).json({ ok: false, message: "Không tìm thấy bảng quảng cáo hoặc bạn không có quyền quản lý." });
  const content = String(req.body?.content || "").trim();
  const speedMs = Number(req.body?.speedMs);
  const textSize = Number(req.body?.textSize);
  const brightness = Number(req.body?.brightness);
  const scroll = req.body?.scroll === true;
  const on = req.body?.on === true;
  if (!content || content.length > 160) return res.status(400).json({ ok: false, message: "Nội dung phải có từ 1 đến 160 ký tự." });
  if (!Number.isInteger(speedMs) || speedMs < 10 || speedMs > 300) return res.status(400).json({ ok: false, message: "Tốc độ phải từ 10 đến 300 ms." });
  if (!Number.isInteger(textSize) || textSize < 1 || textSize > 4) return res.status(400).json({ ok: false, message: "Cỡ chữ phải từ 1 đến 4." });
  if (!Number.isInteger(brightness) || brightness < 0 || brightness > 100) return res.status(400).json({ ok: false, message: "Độ sáng phải từ 0 đến 100%." });
  db.prepare(`UPDATE ads SET content = ?, speed_ms = ?, text_size = ?, brightness = ?, scroll = ?, is_on = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE board_id = ?`)
    .run(content, speedMs, textSize, brightness, scroll ? 1 : 0, on ? 1 : 0, req.user.id, board.id);
  const ad = getAdForBoard(board.id);
  // Khong coi MQTT publish la da den ESP32 neu thiet bi dang offline.
  // Noi dung van duoc luu vao SQLite va se dong bo khi ESP32 gui telemetry tro lai.
  if (!isEspOnline()) {
    adSyncPending = true;
    return res.json({ ok: true, published: false, message: "Đã lưu quảng cáo. ESP32 đang ngoại tuyến; nội dung sẽ được gửi khi thiết bị kết nối lại.", ad });
  }
  try {
    await publishCommand(adPayload(ad, board));
    res.json({ ok: true, published: true, message: "Đã lưu và gửi nội dung quảng cáo đến ESP32.", ad });
  } catch (err) {
    adSyncPending = true;
    res.json({ ok: true, published: false, message: "Đã lưu quảng cáo. ESP32 sẽ nhận khi kết nối MQTT trở lại.", ad });
  }
});

// Admin user management
app.get("/api/admin/users", requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT u.id, u.username, u.display_name, u.role, u.active, u.created_at,
    b.id AS board_id, b.board_key, b.name AS board_name
    FROM users u LEFT JOIN boards b ON b.owner_user_id = u.id ORDER BY u.id`).all();
  res.json(rows);
});
app.get("/api/admin/boards", requireAuth, requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT b.id, b.board_key, b.name, b.owner_user_id, u.username AS owner_username
    FROM boards b LEFT JOIN users u ON u.id = b.owner_user_id ORDER BY b.id`).all());
});
app.post("/api/admin/users", requireAuth, requireAdmin, (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const displayName = String(req.body?.displayName || "").trim();
  const password = String(req.body?.password || "");
  if (!/^[a-z0-9_.-]{3,24}$/.test(username)) return res.status(400).json({ ok: false, message: "Tên đăng nhập: 3–24 ký tự, chữ thường, số, . _ -" });
  if (!displayName || displayName.length > 60) return res.status(400).json({ ok: false, message: "Vui lòng nhập tên hiển thị (tối đa 60 ký tự)." });
  if (password.length < 8) return res.status(400).json({ ok: false, message: "Mật khẩu cần ít nhất 8 ký tự." });
  try {
    const result = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'user')")
      .run(username, displayName, bcrypt.hashSync(password, 10));
    res.json({ ok: true, id: result.lastInsertRowid, message: "Đã tạo tài khoản người dùng." });
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) return res.status(409).json({ ok: false, message: "Tên đăng nhập đã tồn tại." });
    res.status(500).json({ ok: false, message: "Không tạo được tài khoản." });
  }
});
app.patch("/api/admin/users/:id", requireAuth, requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const target = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  if (!target || target.role === "admin") return res.status(404).json({ ok: false, message: "Không tìm thấy tài khoản người dùng." });
  const active = req.body?.active === undefined ? target.active : (req.body.active ? 1 : 0);
  const displayName = req.body?.displayName === undefined ? target.display_name : String(req.body.displayName).trim();
  const newPassword = req.body?.newPassword === undefined ? "" : String(req.body.newPassword);
  const boardId = req.body?.boardId === undefined ? undefined : (req.body.boardId === null || req.body.boardId === "" ? null : Number(req.body.boardId));
  if (!displayName || displayName.length > 60) return res.status(400).json({ ok: false, message: "Tên hiển thị không hợp lệ." });
  if (newPassword && newPassword.length < 8) return res.status(400).json({ ok: false, message: "Mật khẩu mới cần ít nhất 8 ký tự." });
  const update = db.transaction(() => {
    db.prepare("UPDATE users SET active = ?, display_name = ? WHERE id = ?").run(active, displayName, userId);
    if (newPassword) db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(newPassword, 10), userId);
    if (boardId !== undefined) {
      if (boardId !== null) {
        const board = db.prepare("SELECT id FROM boards WHERE id = ?").get(boardId);
        if (!board) throw new Error("BOARD_NOT_FOUND");
        db.prepare("UPDATE boards SET owner_user_id = NULL WHERE owner_user_id = ?").run(userId);
        db.prepare("UPDATE boards SET owner_user_id = ? WHERE id = ?").run(userId, boardId);
      } else {
        db.prepare("UPDATE boards SET owner_user_id = NULL WHERE owner_user_id = ?").run(userId);
      }
    }
  });
  try { update(); res.json({ ok: true, message: "Đã cập nhật tài khoản." }); }
  catch (err) { res.status(err.message === "BOARD_NOT_FOUND" ? 400 : 500).json({ ok: false, message: err.message === "BOARD_NOT_FOUND" ? "Bảng quảng cáo không tồn tại." : "Không cập nhật được tài khoản." }); }
});

app.get("/api/health", (req, res) => res.json({ ok: true, mqttConnected: mqttClient.connected, esp32Online: isEspOnline() }));

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`SMART FARM + LAB 3.2 dang lang nghe tren cong ${PORT}`);
  console.log(`MQTT: ${MQTT_URL}`);
  console.log(`Telemetry: ${TELEMETRY_TOPIC}`);
  console.log(`Command:   ${COMMAND_TOPIC}`);
  console.log("Tài khoản demo: admin / Admin@12345 | demo / Demo@12345");
});

function shutdown() {
  console.log("Đang đóng máy chủ...");
  mqttClient.end(true, () => { db.close(); server.close(() => process.exit(0)); });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

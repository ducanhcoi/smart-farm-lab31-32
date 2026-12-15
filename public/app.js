const $ = (id) => document.getElementById(id);
let currentUser = null;
let latestState = null;
let charts = {};
let activeAds = [];
let adminUsers = [];
let adminBoards = [];
let refreshTimer = null;

function fmt(value, digits = 1) {
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "--";
  return Number(value).toFixed(digits);
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }
  });
  let result = {};
  try { result = await response.json(); } catch (_) {}
  if (response.status === 401 && url !== "/api/auth/login" && url !== "/api/auth/me") {
    showLogin("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
  }
  if (!response.ok) throw new Error(result.message || `Yêu cầu thất bại (${response.status}).`);
  return result;
}
function setMessage(id, message, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("error", error);
}
function showLogin(message = "") {
  currentUser = null;
  if (refreshTimer) clearInterval(refreshTimer);
  $("appShell").classList.add("hidden");
  $("loginScreen").classList.remove("hidden");
  setMessage("loginMessage", message, !!message);
  $("loginPassword").value = "";
}
function showApp(user) {
  currentUser = user;
  $("loginScreen").classList.add("hidden");
  $("appShell").classList.remove("hidden");
  $("userName").textContent = user.displayName;
  $("userRole").textContent = user.role === "admin" ? "ADMINISTRATOR" : "USER";
  $("userAvatar").textContent = (user.displayName || user.username || "U").trim().charAt(0).toUpperCase();
  $("usersNav").classList.toggle("hidden", user.role !== "admin");
  document.querySelectorAll(".toggle, #autoBtn, #manualBtn").forEach(el => { el.disabled = user.role !== "admin"; });
  if (refreshTimer) clearInterval(refreshTimer);
  refresh();
  refreshTimer = setInterval(refresh, 2500);
  loadAds();
}

function makeChart(canvasId, label, stroke, suffix = "") {
  if (typeof Chart === "undefined") return null;
  const canvas = $(canvasId);
  if (!canvas) return null;
  return new Chart(canvas, {
    type: "line",
    data: { labels: [], datasets: [{ label, data: [], borderColor: stroke, backgroundColor: stroke + "20", fill: true, tension: .3, pointRadius: 1.5, borderWidth: 2 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { maxTicksLimit: 5, color: "#87958d", font: { size: 9 } }, grid: { display: false } },
        y: { ticks: { color: "#87958d", font: { size: 9 }, callback: v => `${v}${suffix}` }, grid: { color: "#edf1ee" } }
      }
    }
  });
}
charts.temperature = makeChart("temperatureChart", "Nhiệt độ", "#db8a4d", "°");
charts.humidity = makeChart("humidityChart", "Độ ẩm không khí", "#559ac6", "%");
charts.soil = makeChart("soilChart", "Độ ẩm đất", "#70a05b", "%");
function setChartData(chart, rows, key) {
  if (!chart) return;
  chart.data.labels = rows.map(row => new Date(row.time).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  chart.data.datasets[0].data = rows.map(row => row[key]);
  chart.update("none");
}
function showNotice(message, error = false) {
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}
function updateDevice(device, isOn) {
  const button = document.querySelector(`[data-device="${device}"]`);
  if (button) button.classList.toggle("on", !!isOn);
  const labels = { pump: "pumpState", fan: "fanState", light: "lightState" };
  if ($(labels[device])) $(labels[device]).textContent = isOn ? "Đang bật" : "Đang tắt";
}
function renderState(state) {
  latestState = state;
  $("temperature").textContent = fmt(state.temperature);
  $("humidity").textContent = fmt(state.humidity);
  $("soil").textContent = fmt(state.soil, 0);
  $("light").textContent = fmt(state.light, 0);
  $("waterDistance").textContent = fmt(state.water_distance);
  const online = !!state.esp32Online;
  $("connectionDot").parentElement.classList.toggle("online", online);
  $("connectionText").textContent = online ? "ESP32 trực tuyến" : "Chưa nhận dữ liệu ESP32";
  $("sideStatusDot").classList.toggle("online", online);
  $("sideStatusTitle").textContent = online ? "ESP32 đang trực tuyến" : "ESP32 ngoại tuyến";
  $("sideStatusSub").textContent = state.mqttConnected ? "MQTT đã kết nối" : "MQTT chưa kết nối";
  $("lastUpdate").textContent = state.lastSeen ? new Date(state.lastSeen).toLocaleTimeString("vi-VN") : "Chưa có dữ liệu";
  const auto = state.autoMode !== false;
  $("modePill").textContent = auto ? "AUTO MODE" : "MANUAL MODE";
  $("autoBtn").classList.toggle("active", auto);
  $("manualBtn").classList.toggle("active", !auto);
  $("modeHint").textContent = auto ? "Thiết bị đang vận hành tự động theo cảm biến." : "Chế độ thủ công đang được bật.";
  updateDevice("pump", state.pump);
  updateDevice("fan", state.fan);
  updateDevice("light", state.lightOn);
  document.querySelectorAll(".toggle, #autoBtn, #manualBtn").forEach(el => {
    el.disabled = currentUser?.role !== "admin" || !online || (el.classList.contains("toggle") && auto);
  });
  if (!online) showNotice("Chưa có telemetry mới. Hãy chạy mô phỏng Wokwi và kiểm tra MQTT.", true);
  else if (!state.mqttConnected) showNotice("ESP32 vừa gửi dữ liệu nhưng website chưa có kết nối broker ổn định.", true);
  else if (currentUser?.role !== "admin") showNotice("Tài khoản User chỉ có quyền quản lý bảng quảng cáo được cấp.");
  else showNotice("ESP32, MQTT và dữ liệu cảm biến đang hoạt động.");
  if (state.ad_current_content) $("adDeviceContent").textContent = state.ad_current_content;
}
async function refresh() {
  if (!currentUser) return;
  try {
    const [state, rows] = await Promise.all([api("/api/state"), api("/api/history")]);
    renderState(state);
    setChartData(charts.temperature, rows, "temperature");
    setChartData(charts.humidity, rows, "humidity");
    setChartData(charts.soil, rows, "soil");
  } catch (err) {
    if (currentUser) showNotice("Không đọc được dữ liệu: " + err.message, true);
  }
}
async function sendCommand(command) {
  try {
    await api("/api/control", { method: "POST", body: JSON.stringify(command) });
    showNotice("Đã gửi lệnh đến ESP32. Đang chờ trạng thái phản hồi...");
  } catch (err) { showNotice(err.message, true); }
}

function switchPage(page) {
  if (page === "users" && currentUser?.role !== "admin") page = "overview";
  document.querySelectorAll(".page-section").forEach(section => section.classList.add("hidden"));
  const sectionId = { overview: "overviewPage", advertising: "advertisingPage", users: "usersPage" }[page];
  $(sectionId).classList.remove("hidden");
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  $("pageTitle").textContent = { overview: "Tổng quan hệ thống", advertising: "Quản lý quảng cáo", users: "Quản lý người dùng" }[page];
  if (page === "advertising") loadAds();
  if (page === "users") loadUsers();
}

async function loadAds() {
  if (!currentUser) return;
  try {
    activeAds = await api("/api/ads");
    const board = activeAds[0];
    const noBoard = !board;
    $("noBoardMessage").classList.toggle("hidden", !noBoard);
    $("adForm").classList.toggle("hidden", noBoard);
    $("adBoardBadge").textContent = board?.board_key || "CHƯA ĐƯỢC CẤP";
    if (!board) {
      $("adBoardKeyInfo").textContent = "Chưa được cấp";
      $("adOwnerInfo").textContent = "--";
      return;
    }
    $("adBoardId").value = board.id;
    $("adContent").value = board.content || "";
    $("adSpeed").value = board.speed_ms ?? 40;
    $("adSpeedValue").textContent = `${$("adSpeed").value} ms`;
    $("adTextSize").value = String(board.text_size ?? 2);
    $("adBrightness").value = board.brightness ?? 100;
    $("adBrightnessValue").textContent = `${$("adBrightness").value}%`;
    $("adScroll").checked = !!board.scroll;
    $("adOn").checked = !!board.is_on;
    $("adBoardKeyInfo").textContent = board.board_key;
    $("adOwnerInfo").textContent = board.owner_name || board.owner_username || "Chưa phân công";
    $("adUpdatedInfo").textContent = board.updated_at ? new Date(board.updated_at).toLocaleString("vi-VN") : "Chưa cập nhật";
    $("adDeviceContent").textContent = latestState?.ad_current_content || "Chưa có phản hồi từ ESP32";
    updateAdPreview();
    setMessage("adMessage", "");
  } catch (err) { setMessage("adMessage", err.message, true); }
}
function updateAdPreview() {
  const content = $("adContent").value || "Nội dung quảng cáo";
  const size = Number($("adTextSize").value || 2);
  $("adCharCount").textContent = content.length;
  $("adPreviewText").textContent = content;
  $("adPreviewText").style.fontSize = `${Math.max(10, 8 * size)}px`;
  $("adPreviewText").style.opacity = $("adOn").checked ? "1" : ".3";
}
async function saveAd(event) {
  event.preventDefault();
  const boardId = $("adBoardId").value;
  if (!boardId) return;
  const payload = {
    content: $("adContent").value.trim(),
    speedMs: Number($("adSpeed").value),
    textSize: Number($("adTextSize").value),
    brightness: Number($("adBrightness").value),
    scroll: $("adScroll").checked,
    on: $("adOn").checked
  };
  const button = $("saveAdBtn");
  button.disabled = true;
  button.textContent = "Đang lưu và gửi...";
  try {
    const result = await api(`/api/ads/${boardId}/update`, { method: "POST", body: JSON.stringify(payload) });
    setMessage("adMessage", result.message, !result.published);
    await loadAds();
  } catch (err) { setMessage("adMessage", err.message, true); }
  finally { button.disabled = false; button.innerHTML = 'Lưu và gửi đến ESP32 <span>→</span>'; }
}

async function loadUsers() {
  if (currentUser?.role !== "admin") return;
  try {
    [adminUsers, adminBoards] = await Promise.all([api("/api/admin/users"), api("/api/admin/boards")]);
    renderUsers();
  } catch (err) { setMessage("usersMessage", err.message, true); }
}
function renderUsers() {
  const body = $("usersTableBody");
  body.innerHTML = "";
  const people = adminUsers.filter(user => user.role !== "admin");
  if (!people.length) {
    body.innerHTML = '<tr><td colspan="5" class="table-empty">Chưa có tài khoản người dùng.</td></tr>';
    return;
  }
  people.forEach(user => {
    const tr = document.createElement("tr");
    const boardOptions = ['<option value="">Chưa cấp</option>', ...adminBoards.map(board => `<option value="${board.id}" ${Number(user.board_id) === Number(board.id) ? "selected" : ""}>${escapeHtml(board.board_key)}</option>`)].join("");
    tr.innerHTML = `
      <td><div class="user-cell"><strong>${escapeHtml(user.display_name)}</strong><small>@${escapeHtml(user.username)}</small></div></td>
      <td><span class="role-chip user">USER</span></td>
      <td><span class="status-chip ${user.active ? "active" : "inactive"}">${user.active ? "ĐANG HOẠT ĐỘNG" : "ĐÃ KHÓA"}</span></td>
      <td><select class="board-select" aria-label="Cấp bảng quảng cáo">${boardOptions}</select></td>
      <td><div class="row-actions"><button class="save-board">Lưu quyền</button><button class="toggle-user ${user.active ? "danger" : ""}">${user.active ? "Khóa" : "Mở"}</button><button class="reset-user-password">Đặt MK</button></div></td>`;
    tr.querySelector(".save-board").addEventListener("click", async () => {
      const select = tr.querySelector(".board-select");
      try {
        await api(`/api/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ boardId: select.value || null }) });
        setMessage("usersMessage", `Đã cập nhật quyền bảng quảng cáo cho ${user.username}.`);
        await loadUsers();
      } catch (err) { setMessage("usersMessage", err.message, true); }
    });
    tr.querySelector(".toggle-user").addEventListener("click", async () => {
      try {
        await api(`/api/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ active: !user.active }) });
        setMessage("usersMessage", user.active ? `Đã khóa ${user.username}.` : `Đã mở ${user.username}.`);
        await loadUsers();
      } catch (err) { setMessage("usersMessage", err.message, true); }
    });
    tr.querySelector(".reset-user-password").addEventListener("click", async () => {
      const nextPassword = window.prompt(`Nhập mật khẩu mới cho ${user.username} (ít nhất 8 ký tự):`);
      if (nextPassword === null) return;
      try {
        await api(`/api/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ newPassword: nextPassword }) });
        setMessage("usersMessage", `Đã đặt lại mật khẩu cho ${user.username}.`);
      } catch (err) { setMessage("usersMessage", err.message, true); }
    });
    body.appendChild(tr);
  });
}
async function createUser(event) {
  event.preventDefault();
  const payload = {
    displayName: $("newDisplayName").value.trim(),
    username: $("newUsername").value.trim().toLowerCase(),
    password: $("newUserPassword").value
  };
  try {
    const result = await api("/api/admin/users", { method: "POST", body: JSON.stringify(payload) });
    setMessage("createUserMessage", result.message);
    $("createUserForm").reset();
    await loadUsers();
  } catch (err) { setMessage("createUserMessage", err.message, true); }
}

// Event handlers
$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  setMessage("loginMessage", "Đang xác thực...");
  try {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ username: $("loginUsername").value, password: $("loginPassword").value }) });
    setMessage("loginMessage", "");
    showApp(result.user);
  } catch (err) { setMessage("loginMessage", err.message, true); }
});
$("logoutBtn").addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) }); } catch (_) {}
  showLogin("Bạn đã đăng xuất.");
});
document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => switchPage(button.dataset.page)));
$("autoBtn").addEventListener("click", () => sendCommand({ type: "mode", value: "AUTO" }));
$("manualBtn").addEventListener("click", () => sendCommand({ type: "mode", value: "MANUAL" }));
document.querySelectorAll(".toggle").forEach(button => button.addEventListener("click", () => {
  if (!latestState || currentUser?.role !== "admin") return;
  const device = button.dataset.device;
  const current = device === "pump" ? !!latestState.pump : device === "fan" ? !!latestState.fan : !!latestState.lightOn;
  sendCommand({ type: "device", device, value: !current });
}));
$("adForm").addEventListener("submit", saveAd);
["adContent", "adTextSize", "adOn"].forEach(id => $(id).addEventListener("input", updateAdPreview));
$("adSpeed").addEventListener("input", () => { $("adSpeedValue").textContent = `${$("adSpeed").value} ms`; });
$("adBrightness").addEventListener("input", () => { $("adBrightnessValue").textContent = `${$("adBrightness").value}%`; });
$("createUserForm").addEventListener("submit", createUser);
$("reloadUsersBtn").addEventListener("click", loadUsers);
$("changePasswordBtn").addEventListener("click", () => { $("passwordModal").classList.remove("hidden"); setMessage("passwordMessage", ""); });
$("closePasswordModal").addEventListener("click", () => $("passwordModal").classList.add("hidden"));
$("passwordModal").addEventListener("click", (event) => { if (event.target === $("passwordModal")) $("passwordModal").classList.add("hidden"); });
$("passwordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const next = $("newPassword").value;
  if (next !== $("confirmPassword").value) return setMessage("passwordMessage", "Hai mật khẩu mới không trùng nhau.", true);
  try {
    const result = await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ oldPassword: $("oldPassword").value, newPassword: next }) });
    setMessage("passwordMessage", result.message);
    $("passwordForm").reset();
    setTimeout(() => $("passwordModal").classList.add("hidden"), 900);
  } catch (err) { setMessage("passwordMessage", err.message, true); }
});

async function bootstrap() {
  try {
    const auth = await api("/api/auth/me");
    if (auth.authenticated) showApp(auth.user);
    else showLogin();
  } catch (err) { showLogin("Không kết nối được máy chủ website: " + err.message); }
}
bootstrap();

import { upload } from "@vercel/blob/client";
import "./style.css";

const app = document.getElementById("app");
const state = {
  csrf: "",
  session: { role: "guest" },
  settings: { site_name: "Bangla Hub" },
  error: ""
};

const categoryNames = { Movie: "মুভি", Series: "সিরিজ", Viral: "ভাইরাল ভিডিও" };
const reportNames = {
  copyright: "কপিরাইট বা অনুমতি সংক্রান্ত সমস্যা",
  inappropriate: "অনুপযুক্ত কনটেন্ট",
  broken: "ভিডিও চলছে না",
  other: "অন্যান্য সমস্যা"
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.method && options.method !== "GET") headers["x-csrf-token"] = state.csrf;
  const response = await fetch(`/api/${path}`, {
    method: options.method || "GET",
    credentials: "same-origin",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function goto(path) {
  state.error = "";
  const target = `#/${path.replace(/^\/+/, "")}`;
  if (location.hash === target) render();
  else location.hash = target;
}

function routeParts() {
  return decodeURIComponent(location.hash.replace(/^#\/?/, "")).split("/").filter(Boolean);
}

function header() {
  const title = esc(state.settings.site_name || "Bangla Hub");
  const logo = state.settings.logo_url
    ? `<img src="${esc(state.settings.logo_url)}" alt="${title}">`
    : `<span class="brand-mark">${esc([...title][0] || "B")}</span>`;
  const links = [
    `<a href="#/">হোম</a>`,
    state.session.role === "admin"
      ? `<a href="#/admin">অ্যাডমিন</a><a href="#/admin/videos">ভিডিও</a>`
      : "",
    state.session.role === "customer"
      ? `<a href="#/account">আমার অ্যাকাউন্ট</a>`
      : `<a href="#/login/customer">কাস্টমার লগইন</a><a href="#/register">অ্যাকাউন্ট খুলুন</a>`,
    state.session.role === "admin"
      ? `<a href="#/logout">লগআউট</a>`
      : state.session.role === "customer" ? `<a href="#/logout">লগআউট</a>` : `<a href="#/login/admin">অ্যাডমিন লগইন</a>`
  ].filter(Boolean).join("");
  return `<header class="site-header"><a class="brand" href="#/">${logo}${title}</a><nav>${links}</nav></header>`;
}

function shell(content, { container = true, main = true } = {}) {
  const pageContent = main
    ? `<main class="${container ? "container" : ""}">${content}</main>`
    : content;
  app.innerHTML = `${header()}${pageContent}<footer class="footer">Bangla Hub · কেবল অনুমতিপ্রাপ্ত ভিডিও দেখুন</footer>`;
  attachAdFrames();
}

function showError(error) {
  state.error = error instanceof Error ? error.message : String(error);
}

function notice(text, isError = false) {
  return `<p class="notice${isError ? " error" : ""}" role="alert">${esc(text)}</p>`;
}

async function renderHome() {
  const parts = routeParts();
  const query = parts[1] === "search" ? parts.slice(2).join(" ") : "";
  const category = parts[1] === "category" ? parts.slice(2).join(" ") : "";
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (category) params.set("category", category);
  const response = await api(`videos${params.size ? `?${params}` : ""}`);
  const videos = response.videos;
  const cards = videos.map((video) => `
    <article class="card">
      <a href="#/watch/${Number(video.id)}" aria-label="${esc(video.title)}">
        ${video.thumb_url
          ? `<img class="card-poster" src="${esc(video.thumb_url)}" alt="${esc(video.title)}" loading="lazy">`
          : `<div class="card-poster poster-placeholder">▶</div>`}
      </a>
      <div class="card-info">
        <span class="category">${esc(categoryNames[video.category] || video.category)}</span>
        <h2><a href="#/watch/${Number(video.id)}">${esc(video.title)}</a></h2>
        <small>${Number(video.views).toLocaleString()} বার দেখা হয়েছে</small>
      </div>
    </article>
  `).join("");
  const activeCategory = category || "";
  const chips = [
    ["", "সব ভিডিও"], ["Movie", "মুভি"], ["Series", "সিরিজ"], ["Viral", "ভাইরাল ভিডিও"]
  ].map(([value, label]) => `<button class="${activeCategory === value ? "active" : ""}" data-category="${value}">${label}</button>`).join("");
  const content = `
    ${state.error ? notice(state.error, true) : ""}
    <section class="hero"${state.settings.cover_url ? ` style="background-image:linear-gradient(rgba(9,9,9,.58),rgba(9,9,9,.92)),url('${esc(state.settings.cover_url)}')"` : ""}>
      <h1>আপনার পছন্দের ভিডিও দেখুন</h1>
      <p>মুভি, ওয়েব সিরিজ এবং ভিডিও এক জায়গায়</p>
      <form class="search" id="searchForm"><input name="q" value="${esc(query)}" placeholder="ভিডিও খুঁজুন..." aria-label="ভিডিও খুঁজুন"><button type="submit">খুঁজুন</button></form>
    </section>
    <nav class="categories" aria-label="ক্যাটাগরি">${chips}</nav>
    ${cards ? `<section class="grid">${cards}</section>` : `<section class="empty"><h2>কোনো ভিডিও পাওয়া যায়নি</h2><p>নতুন ভিডিও admin panel থেকে যোগ করুন।</p></section>`}
  `;
  shell(content);
}

async function renderWatch(id) {
  const { video } = await api(`videos/${Number(id)}`);
  const viewed = await api(`videos/${Number(id)}/view`, { method: "POST", body: {} });
  const ads = [1, 2, 3, 4].map((slot) => state.settings[`ad_slot_${slot}`] || "");
  const slots = ads.map((code, index) => code ? `<div class="ad-slot"><iframe class="ad-frame" data-slot="${index + 1}" title="বিজ্ঞাপন ${index + 1}" sandbox="allow-scripts allow-popups"></iframe></div>` : "").join("");
  shell(`
    <section class="page">
      <div class="player"><video controls playsinline preload="metadata" ${video.thumb_url ? `poster="${esc(video.thumb_url)}"` : ""}><source src="${esc(video.video_url)}">আপনার ব্রাউজার ভিডিও চালাতে পারে না।</video></div>
      ${slots}
      <section class="video-meta">
        <h1>${esc(video.title)}</h1>
        <p>${esc(categoryNames[video.category] || video.category)} · ${Number(viewed.views).toLocaleString()} বার দেখা হয়েছে</p>
        <p>${esc(video.description).replace(/\n/g, "<br>")}</p>
        <a class="secondary" href="#/report/${Number(video.id)}">ভিডিও রিপোর্ট করুন</a>
      </section>
    </section>
  `);
  attachAdFrames(ads);
}

function attachAdFrames(codes = []) {
  document.querySelectorAll("iframe.ad-frame").forEach((frame) => {
    const index = Number(frame.dataset.slot) - 1;
    if (codes[index]) frame.srcdoc = codes[index];
  });
}

function renderLogin(role) {
  const admin = role === "admin";
  shell(`
    <section class="auth-card">
      <h1>${admin ? "অ্যাডমিন লগইন" : "কাস্টমার লগইন"}</h1>
      ${state.error ? notice(state.error, true) : ""}
      <form id="loginForm">
        <input type="hidden" name="role" value="${admin ? "admin" : "customer"}">
        <div class="field"><label>${admin ? "ইমেইল" : "কাস্টমার আইডি অথবা ইমেইল"}</label><input name="identity" autocomplete="username" required></div>
        <div class="field"><label>পাসওয়ার্ড</label><input type="password" name="password" autocomplete="current-password" required></div>
        <button class="primary" type="submit">লগইন</button>
      </form>
      ${admin ? `<p class="hint">Admin account Vercel Environment Variables দিয়ে প্রথমবার তৈরি হয়।</p>` : `<p class="hint"><a href="#/recover">পাসওয়ার্ড ভুলে গেছেন?</a> · <a href="#/register">নতুন account খুলুন</a></p>`}
    </section>
  `, { main: !admin });
}

function renderRegister() {
  shell(`
    <section class="auth-card">
      <h1>নতুন কাস্টমার account</h1>
      ${state.error ? notice(state.error, true) : ""}
      <form id="registerForm">
        <div class="field"><label>ইমেইল</label><input name="email" type="email" autocomplete="email" required></div>
        <div class="field"><label>পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)</label><input name="password" type="password" minlength="8" autocomplete="new-password" required></div>
        <div class="field"><label>পাসওয়ার্ড আবার লিখুন</label><input name="password_confirm" type="password" minlength="8" autocomplete="new-password" required></div>
        <div class="field"><label>Recovery code (কমপক্ষে ১২ অক্ষর)</label><input name="recovery_code" type="password" minlength="12" autocomplete="new-password" required></div>
        <div class="field"><label>Recovery code আবার লিখুন</label><input name="recovery_code_confirm" type="password" minlength="12" autocomplete="new-password" required></div>
        <button class="primary" type="submit">Account তৈরি করুন</button>
      </form>
      <p class="hint">Recovery code নিরাপদে রাখুন। Password reset করতে এটি লাগবে।</p>
    </section>
  `);
}

function renderRecover() {
  shell(`
    <section class="auth-card">
      <h1>Account পুনরুদ্ধার</h1>
      ${state.error ? notice(state.error, true) : ""}
      <form id="recoverForm">
        <div class="field"><label>ইমেইল অথবা কাস্টমার ID</label><input name="identity" required></div>
        <div class="field"><label>Recovery code</label><input name="recovery_code" type="password" required></div>
        <div class="field"><label>নতুন password</label><input name="password" type="password" minlength="8" required></div>
        <div class="field"><label>নতুন password আবার লিখুন</label><input name="password_confirm" type="password" minlength="8" required></div>
        <button class="primary" type="submit">Password reset করুন</button>
      </form>
    </section>
  `);
}

function adminNav(active) {
  const items = [
    ["", "Dashboard"], ["videos", "ভিডিও"], ["reports", "রিপোর্ট"], ["customers", "কাস্টমার"], ["settings", "সেটিংস"]
  ];
  return `<nav class="admin-nav">${items.map(([path, label]) => `<a class="${path === active ? "active" : ""}" href="#/admin${path ? `/${path}` : ""}">${label}</a>`).join("")}</nav>`;
}

function adminLayout(active, content) {
  shell(`<section class="page"><h1>Admin panel</h1>${adminNav(active)}${content}</section>`);
}

async function renderAdminDashboard() {
  const data = await api("admin/dashboard");
  const videos = data.videos.map((video) => `
    <tr>
      <td>${esc(video.title)}</td><td>${esc(categoryNames[video.category] || video.category)}</td><td>${Number(video.views).toLocaleString()}</td>
      <td><div class="table-actions"><a class="secondary" href="#/admin/videos/${Number(video.id)}">Edit</a><button class="danger" data-delete-video="${Number(video.id)}">Delete</button></div></td>
    </tr>`).join("");
  adminLayout("", `
    <div class="stats"><div class="stat"><strong>${data.videos.length}</strong><span>ভিডিও</span></div><div class="stat"><strong>${data.customers}</strong><span>কাস্টমার</span></div><div class="stat"><strong>${data.reports.pending}</strong><span>নতুন রিপোর্ট</span></div></div>
    <p><a class="primary" href="#/admin/videos/new">+ ভিডিও যোগ করুন</a></p>
    ${videos ? `<div class="table-panel table-wrap"><table><thead><tr><th>শিরোনাম</th><th>ক্যাটাগরি</th><th>Real views</th><th>কাজ</th></tr></thead><tbody>${videos}</tbody></table></div>` : `<p class="empty">এখনও ভিডিও যোগ করা হয়নি।</p>`}
  `);
}

async function renderAdminVideos() {
  const data = await api("admin/dashboard");
  const rows = data.videos.map((video) => `
    <tr><td>${esc(video.title)}</td><td>${esc(categoryNames[video.category] || video.category)}</td><td>${Number(video.views).toLocaleString()}</td>
      <td><div class="table-actions"><a class="secondary" href="#/admin/videos/${Number(video.id)}">Edit</a><button class="danger" data-delete-video="${Number(video.id)}">Delete</button></div></td></tr>
  `).join("");
  adminLayout("videos", `<p><a class="primary" href="#/admin/videos/new">+ ভিডিও যোগ করুন</a></p>${rows ? `<div class="table-panel table-wrap"><table><thead><tr><th>শিরোনাম</th><th>ক্যাটাগরি</th><th>Real views</th><th>কাজ</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="empty">কোনো ভিডিও নেই।</p>`}`);
}

function videoForm(video = {}) {
  const editing = Boolean(video.id);
  return `
    <form class="panel admin-upload" id="videoForm" data-video-id="${editing ? Number(video.id) : ""}">
      <h2>${editing ? "ভিডিও সম্পাদনা" : "নতুন ভিডিও যোগ"}</h2>
      ${state.error ? notice(state.error, true) : ""}
      <div class="form-grid">
        <div class="field"><label>শিরোনাম</label><input name="title" maxlength="255" value="${esc(video.title)}" required></div>
        <div class="field"><label>ক্যাটাগরি</label><select name="category" required>
          <option value="">বেছে নিন</option>${Object.entries(categoryNames).map(([key, value]) => `<option value="${key}" ${video.category === key ? "selected" : ""}>${value}</option>`).join("")}
        </select></div>
        <div class="field wide"><label>বিবরণ</label><textarea name="description" rows="4" maxlength="10000">${esc(video.description)}</textarea></div>
        <div class="field wide"><label>Direct HTTPS video URL (MP4/WebM/OGG)</label><input name="video_url" type="url" value="${esc(video.video_url)}" placeholder="https://cdn.example.com/video.mp4"></div>
        <div class="field wide"><label>Thumbnail HTTPS URL (ঐচ্ছিক)</label><input name="thumb_url" type="url" value="${esc(video.thumb_url)}"></div>
        <div class="field wide"><label>অথবা video file upload (সর্বোচ্চ 500 MB)</label><input name="video_file" type="file" accept="video/mp4,video/webm,video/ogg"></div>
      </div>
      <div class="upload-progress" id="uploadProgress" hidden><span></span></div>
      <button class="primary" type="submit">${editing ? "সেভ করুন" : "ভিডিও যোগ করুন"}</button>
    </form>
  `;
}

async function renderAdminVideoForm(id) {
  if (!id || id === "new") return adminLayout("videos", videoForm());
  const data = await api(`videos/${Number(id)}`);
  adminLayout("videos", videoForm(data.video));
}

async function renderAdminReports() {
  const data = await api("admin/reports");
  const rows = data.reports.map((report) => `
    <tr><td>${esc(report.video_title || "Deleted video")}</td><td>${esc(reportNames[report.reason] || report.reason)}</td>
      <td>${esc(report.details)}</td><td>${esc(report.status)}</td><td>
        <select data-report-status="${Number(report.id)}">
          ${["pending","reviewed","rejected"].map((status) => `<option value="${status}" ${status === report.status ? "selected" : ""}>${status}</option>`).join("")}
        </select>
      </td></tr>`).join("");
  adminLayout("reports", rows ? `<div class="table-panel table-wrap"><table><thead><tr><th>ভিডিও</th><th>কারণ</th><th>বিস্তারিত</th><th>অবস্থা</th><th>আপডেট</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="empty">কোনো রিপোর্ট নেই।</p>`);
}

async function renderAdminCustomers() {
  const data = await api("admin/customers");
  const rows = data.customers.map((customer) => `
    <tr><td class="customer-id">${esc(customer.customer_id)}</td><td>${esc(customer.email)}</td><td>
      <form class="reset-customer" data-customer-id="${esc(customer.customer_id)}">
        <input name="password" type="password" minlength="8" placeholder="নতুন অস্থায়ী password" required>
        <button class="secondary" type="submit">Reset</button>
      </form>
    </td></tr>`).join("");
  adminLayout("customers", rows ? `<div class="table-panel table-wrap"><table><thead><tr><th>কাস্টমার ID</th><th>ইমেইল</th><th>Password reset</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="empty">কোনো কাস্টমার নেই।</p>`);
}

async function renderAdminSettings() {
  const data = await api("admin/settings");
  const s = data.settings;
  adminLayout("settings", `
    <form id="settingsForm" class="panel">
      ${state.error ? notice(state.error, true) : ""}
      <div class="field"><label>সাইটের নাম</label><input name="site_name" maxlength="100" value="${esc(s.site_name || "Bangla Hub")}" required></div>
      <div class="field"><label>Logo image URL</label><input name="logo_url" type="url" value="${esc(s.logo_url || "")}" placeholder="https://..."></div>
      <div class="field"><label>Cover image URL</label><input name="cover_url" type="url" value="${esc(s.cover_url || "")}" placeholder="https://..."></div>
      <p class="hint">Image file চাইলে নিচের upload controls ব্যবহার করুন।</p>
      <div class="form-grid">
        <div class="field"><label>Logo upload</label><input name="logo_file" type="file" accept="image/jpeg,image/png,image/webp"></div>
        <div class="field"><label>Cover upload</label><input name="cover_file" type="file" accept="image/jpeg,image/png,image/webp"></div>
      </div>
      <h2>ভিডিও পেজের বিজ্ঞাপন</h2>
      ${[1,2,3,4].map((n) => `<div class="field"><label>Ad code ${n}</label><textarea name="ad_slot_${n}" rows="4" maxlength="16000">${esc(s[`ad_slot_${n}`] || "")}</textarea></div>`).join("")}
      <button class="primary" type="submit">সেটিংস সেভ করুন</button>
    </form>
  `);
}

async function renderReport(id) {
  const { video } = await api(`videos/${Number(id)}`);
  shell(`
    <section class="auth-card"><h1>ভিডিও রিপোর্ট</h1><p class="hint">ভিডিও: ${esc(video.title)} · একই network থেকে একবার রিপোর্ট করা যাবে।</p>
      ${state.error ? notice(state.error, true) : ""}
      <form id="reportForm" data-video-id="${Number(id)}">
        <div class="field"><label>কারণ</label><select name="reason" required><option value="">বেছে নিন</option>${Object.entries(reportNames).map(([key, name]) => `<option value="${key}">${name}</option>`).join("")}</select></div>
        <div class="field"><label>বিস্তারিত (ঐচ্ছিক)</label><textarea name="details" maxlength="500" rows="4"></textarea></div>
        <button class="primary" type="submit">রিপোর্ট পাঠান</button>
      </form>
    </section>`);
}

async function renderAccount() {
  if (state.session.role !== "customer") return goto("login/customer");
  shell(`<section class="page"><h1>আমার অ্যাকাউন্ট</h1><div class="panel"><p>কাস্টমার ID</p><p class="customer-id">${esc(state.session.customerId)}</p><p>${esc(state.session.email)}</p><p class="hint">Password ভুলে গেলে recovery code ব্যবহার করুন।</p><a class="secondary" href="#/recover">Password reset</a></div></section>`);
}

async function render() {
  const [resource, sub, id] = routeParts();
  try {
    if (!resource) return await renderHome();
    if (resource === "watch") return await renderWatch(sub);
    if (resource === "login") return renderLogin(sub === "admin" ? "admin" : "customer");
    if (resource === "register") return renderRegister();
    if (resource === "recover") return renderRecover();
    if (resource === "report") return await renderReport(sub);
    if (resource === "account") return await renderAccount();
    if (resource === "logout") {
      await api("auth/logout", { method: "POST", body: {} });
      state.session = { role: "guest" };
      return goto("");
    }
    if (resource === "admin") {
      if (state.session.role !== "admin") return goto("login/admin");
      if (!sub) return await renderAdminDashboard();
      if (sub === "videos" && id) return await renderAdminVideoForm(id);
      if (sub === "videos") return await renderAdminVideos();
      if (sub === "reports") return await renderAdminReports();
      if (sub === "customers") return await renderAdminCustomers();
      if (sub === "settings") return await renderAdminSettings();
    }
    return await renderHome();
  } catch (error) {
    state.error = error.message || "কিছু সমস্যা হয়েছে।";
    if (resource === "admin" && error.message.includes("Administrator")) return goto("login/admin");
    if (resource === "account" && error.message.includes("Customer")) return goto("login/customer");
    if (!resource) {
      shell(`<section class="empty"><h1>সাইট প্রস্তুত নয়</h1>${notice(state.error, true)}<p>Vercel dashboard-এ PostgreSQL, Blob এবং environment variables সংযুক্ত করুন।</p></section>`);
    } else {
      shell(`<section class="empty"><h1>Page লোড হয়নি</h1>${notice(state.error, true)}<a class="secondary" href="#/">হোমে ফিরুন</a></section>`);
    }
  }
}

function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function uploadBlob(file, clientPayload, progressElement) {
  if (!file) return null;
  if (progressElement) progressElement.hidden = false;
  return upload(file.name, file, {
    access: "public",
    handleUploadUrl: "/api/blob",
    clientPayload: JSON.stringify({ ...clientPayload, csrf: state.csrf }),
    onUploadProgress: (progress) => {
      const bar = progressElement?.querySelector("span");
      if (bar) bar.style.width = `${Math.max(0, Math.min(100, progress.percentage))}%`;
    }
  });
}

app.addEventListener("submit", async (event) => {
  const form = event.target;
  event.preventDefault();
  try {
    if (form.id === "searchForm") {
      const query = String(new FormData(form).get("q") || "").trim();
      return goto(query ? `search/${encodeURIComponent(query)}` : "");
    }
    if (form.id === "loginForm") {
      const values = formValues(form);
      const result = await api("auth/login", { method: "POST", body: values });
      state.session = result.session;
      state.csrf = result.csrf;
      return goto(result.session.role === "admin" ? "admin" : "account");
    }
    if (form.id === "registerForm") {
      const result = await api("auth/register", { method: "POST", body: formValues(form) });
      shell(`<section class="auth-card"><h1>অ্যাকাউন্ট তৈরি হয়েছে</h1><p class="hint">আপনার কাস্টমার ID নিরাপদে সংরক্ষণ করুন:</p><p class="customer-id">${esc(result.customerId)}</p><a class="primary" href="#/account">আমার অ্যাকাউন্ট</a></section>`);
      const status = await api("status");
      state.csrf = status.csrf;
      state.session = status.session;
      return;
    }
    if (form.id === "recoverForm") {
      const result = await api("auth/recover", { method: "POST", body: formValues(form) });
      shell(`<section class="auth-card"><h1>Password reset হয়েছে</h1><p class="customer-id">${esc(result.customerId)}</p><p class="hint">এই ID অথবা email এবং নতুন password দিয়ে লগইন করুন।</p><a class="primary" href="#/login/customer">লগইন</a></section>`);
      return;
    }
    if (form.id === "videoForm") {
      const values = formValues(form);
      const file = form.elements.video_file.files[0];
      const videoId = form.dataset.videoId;
      const payload = {
        type: "video",
        title: values.title,
        category: values.category,
        description: values.description,
        thumb_url: values.thumb_url,
        ...(videoId ? { video_id: Number(videoId) } : {})
      };
      if (file) {
        const existingUrl = form.elements.video_url.defaultValue;
        if (values.video_url && (!videoId || values.video_url !== existingUrl)) throw new Error("URL অথবা file—একটি বেছে নিন।");
        await uploadBlob(file, payload, document.getElementById("uploadProgress"));
      } else if (videoId) {
        await api(`videos/${videoId}`, { method: "PATCH", body: values });
      } else {
        await api("videos", { method: "POST", body: values });
      }
      return goto("admin/videos");
    }
    if (form.id === "settingsForm") {
      const values = formValues(form);
      const logo = form.elements.logo_file.files[0];
      const cover = form.elements.cover_file.files[0];
      delete values.logo_file;
      delete values.cover_file;
      await api("admin/settings", { method: "PUT", body: values });
      if (logo) await uploadBlob(logo, { type: "setting", key: "logo_url" });
      if (cover) await uploadBlob(cover, { type: "setting", key: "cover_url" });
      const status = await api("status");
      state.settings = status.settings;
      return goto("admin/settings");
    }
    if (form.id === "reportForm") {
      await api("reports", {
        method: "POST",
        body: { ...formValues(form), video_id: Number(form.dataset.videoId) }
      });
      shell(`<section class="auth-card"><h1>রিপোর্ট পাঠানো হয়েছে</h1><p class="hint">অ্যাডমিন রিপোর্টটি পর্যালোচনা করবেন।</p><a class="secondary" href="#/">হোমে ফিরুন</a></section>`);
      return;
    }
    if (form.classList.contains("reset-customer")) {
      await api(`admin/customers/${encodeURIComponent(form.dataset.customerId)}`, {
        method: "PATCH",
        body: { password: String(new FormData(form).get("password") || "") }
      });
      alert("নতুন password সেট হয়েছে। নিরাপদ মাধ্যমে customer-কে জানান।");
      return render();
    }
  } catch (error) {
    state.error = error.message || "Request failed.";
    await render();
  }
});

app.addEventListener("click", async (event) => {
  const categoryButton = event.target.closest("[data-category]");
  if (categoryButton) {
    const category = categoryButton.dataset.category;
    return goto(category ? `category/${category}` : "");
  }
  const deleteButton = event.target.closest("[data-delete-video]");
  if (deleteButton) {
    if (!confirm("এই ভিডিওটি স্থায়ীভাবে মুছে ফেলবেন?")) return;
    try {
      await api(`videos/${Number(deleteButton.dataset.deleteVideo)}`, { method: "DELETE", body: {} });
      return render();
    } catch (error) {
      state.error = error.message;
      return render();
    }
  }
});

app.addEventListener("change", async (event) => {
  const select = event.target.closest("[data-report-status]");
  if (!select) return;
  try {
    await api(`admin/reports/${Number(select.dataset.reportStatus)}`, { method: "PATCH", body: { status: select.value } });
  } catch (error) {
    alert(error.message);
    await render();
  }
});

window.addEventListener("hashchange", () => render());

async function start() {
  try {
    const status = await api("status");
    state.csrf = status.csrf;
    state.session = status.session;
    state.settings = status.settings;
  } catch (error) {
    state.error = error.message;
  }
  await render();
}

start();

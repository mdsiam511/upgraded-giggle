import {
  HttpError,
  allowedVideoUrl,
  authIsLocked,
  bodyOf,
  clearAuthFailures,
  ensureSchema,
  getClientIp,
  getPool,
  hashIp,
  hashPassword,
  readSession,
  recordAuthFailure,
  requireAdmin,
  requireCsrf,
  requireSameOrigin,
  safeError,
  sendJson,
  verifyPassword,
  writeSession,
  clearSession
} from "./lib.js";
import { del } from "@vercel/blob";
import { randomBytes } from "node:crypto";

const reasons = new Set(["copyright", "inappropriate", "broken", "other"]);
const categories = new Set(["Movie", "Series", "Viral"]);

function routePath(req) {
  return new URL(req.url, `https://${req.headers.host || "localhost"}`).pathname
    .replace(/^\/api\/?/, "")
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);
}

function validateVideo(data) {
  const title = String(data.title || "").trim();
  const category = String(data.category || "").trim();
  const description = String(data.description || "").trim();
  const videoUrl = String(data.video_url || "").trim();
  const thumbUrl = String(data.thumb_url || "").trim();
  if (!title || title.length > 255) throw new HttpError(422, "Title is required and must be under 255 characters.");
  if (!categories.has(category)) throw new HttpError(422, "Choose a valid category.");
  if (!allowedVideoUrl(videoUrl)) throw new HttpError(422, "Use a direct HTTPS MP4, WebM, OGG, or OGV URL.");
  if (description.length > 10000) throw new HttpError(422, "Description is too long.");
  if (thumbUrl && !validHttpsUrl(thumbUrl)) throw new HttpError(422, "Thumbnail must be an HTTPS URL.");
  return { title, category, description, videoUrl, thumbUrl };
}

function validHttpsUrl(value) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

async function getSettings(db) {
  const result = await db.query("SELECT setting_key,setting_value FROM settings");
  return Object.fromEntries(result.rows.map((row) => [row.setting_key, row.setting_value]));
}

export default async function handler(req, res) {
  try {
    const [resource, subresource, third] = routePath(req);
    const method = req.method || "GET";
    if (method === "OPTIONS") {
      res.setHeader("Allow", "GET,POST,PATCH,DELETE,OPTIONS");
      res.statusCode = 204;
      return res.end();
    }

    await ensureSchema();
    const db = getPool();
    const session = readSession(req);
    const url = new URL(req.url, `https://${req.headers.host || "localhost"}`);

    if (resource === "status" && method === "GET") {
      const settings = await getSettings(db);
      writeSession(res, session);
      return sendJson(res, 200, {
        session: { role: session.role, name: session.name, email: session.email, customerId: session.customerId || null },
        csrf: session.csrf,
        settings: {
          site_name: settings.site_name || "Bangla Hub",
          logo_url: settings.logo_url || "",
          cover_url: settings.cover_url || "",
          ad_slot_1: settings.ad_slot_1 || "",
          ad_slot_2: settings.ad_slot_2 || "",
          ad_slot_3: settings.ad_slot_3 || "",
          ad_slot_4: settings.ad_slot_4 || ""
        }
      });
    }

    if (resource === "videos" && method === "GET" && !subresource) {
      const values = [];
      const clauses = [];
      const search = (url.searchParams.get("q") || "").trim();
      const category = (url.searchParams.get("category") || "").trim();
      if (search) {
        values.push(`%${search}%`);
        clauses.push(`(title ILIKE $${values.length} OR description ILIKE $${values.length})`);
      }
      if (category && categories.has(category)) {
        values.push(category);
        clauses.push(`category=$${values.length}`);
      }
      const result = await db.query(
        `SELECT id,title,category,description,video_url,thumb_url,views,created_at
         FROM videos ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
         ORDER BY created_at DESC,id DESC`,
        values
      );
      return sendJson(res, 200, { videos: result.rows });
    }

    if (resource === "videos" && subresource && /^\d+$/.test(subresource)) {
      const id = Number(subresource);
      if (method === "GET" && !third) {
        const result = await db.query(
          "SELECT id,title,category,description,video_url,thumb_url,views,created_at FROM videos WHERE id=$1",
          [id]
        );
        if (!result.rows[0]) throw new HttpError(404, "Video not found.");
        return sendJson(res, 200, { video: result.rows[0] });
      }
      if (third === "view" && method === "POST") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        const ip = getClientIp(req);
        if (ip === "unknown") throw new HttpError(400, "Could not determine viewer address.");
        const viewerHash = hashIp(ip);
        const inserted = await db.query(
          "INSERT INTO video_views(video_id,viewer_hash) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING video_id",
          [id, viewerHash]
        );
        if (inserted.rowCount) await db.query("UPDATE videos SET views=views+1 WHERE id=$1", [id]);
        const result = await db.query("SELECT views FROM videos WHERE id=$1", [id]);
        if (!result.rows[0]) throw new HttpError(404, "Video not found.");
        return sendJson(res, 200, { views: result.rows[0].views, counted: inserted.rowCount === 1 });
      }
      if (method === "PATCH") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        requireAdmin(session);
        const video = validateVideo(bodyOf(req));
        const result = await db.query(
          `UPDATE videos SET title=$1,category=$2,description=$3,video_url=$4,thumb_url=$5
           WHERE id=$6 RETURNING id,title,category,description,video_url,thumb_url,views,created_at`,
          [video.title, video.category, video.description, video.videoUrl, video.thumbUrl, id]
        );
        if (!result.rows[0]) throw new HttpError(404, "Video not found.");
        return sendJson(res, 200, { video: result.rows[0] });
      }
      if (method === "DELETE") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        requireAdmin(session);
        const result = await db.query("DELETE FROM videos WHERE id=$1 RETURNING video_url,thumb_url", [id]);
        if (!result.rows[0]) throw new HttpError(404, "Video not found.");
        for (const mediaUrl of [result.rows[0].video_url, result.rows[0].thumb_url]) {
          if (mediaUrl && process.env.BLOB_READ_WRITE_TOKEN && mediaUrl.includes(".public.blob.vercel-storage.com/")) {
            try { await del(mediaUrl); } catch (error) { console.error("Could not remove Blob object", error); }
          }
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    if (resource === "auth" && subresource === "register" && method === "POST") {
      requireSameOrigin(req);
      requireCsrf(req, session);
      const data = bodyOf(req);
      const email = String(data.email || "").trim().toLowerCase();
      const password = String(data.password || "");
      const passwordConfirm = String(data.password_confirm || "");
      const recoveryCode = String(data.recovery_code || "").trim();
      const recoveryConfirm = String(data.recovery_code_confirm || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, "Enter a valid email address.");
      if (password.length < 8) throw new HttpError(422, "Password must contain at least 8 characters.");
      if (password !== passwordConfirm) throw new HttpError(422, "Passwords do not match.");
      if (recoveryCode.length < 12) throw new HttpError(422, "Recovery code must contain at least 12 characters.");
      if (recoveryCode !== recoveryConfirm) throw new HttpError(422, "Recovery codes do not match.");
      const customerId = `BN${randomBytes(4).toString("hex").toUpperCase()}`;
      try {
        const result = await db.query(
          "INSERT INTO customers(customer_id,email,password_hash,recovery_hash) VALUES($1,$2,$3,$4) RETURNING customer_id,email",
          [customerId, email, await hashPassword(password), await hashPassword(recoveryCode)]
        );
        const user = result.rows[0];
        const newSession = { ...session, role: "customer", id: user.customer_id, customerId: user.customer_id, email: user.email, name: user.email };
        writeSession(res, newSession);
        return sendJson(res, 201, { customerId: user.customer_id });
      } catch (error) {
        if (error.code === "23505") throw new HttpError(409, "An account with this email already exists.");
        throw error;
      }
    }

    if (resource === "auth" && subresource === "login" && method === "POST") {
      requireSameOrigin(req);
      requireCsrf(req, session);
      const data = bodyOf(req);
      const ip = getClientIp(req);
      const role = data.role === "admin" ? "admin" : "customer";
      if (await authIsLocked(db, `login-${role}`, ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
      const identity = String(data.identity || "").trim();
      const password = String(data.password || "");
      const result = role === "admin"
        ? await db.query("SELECT id,email,password_hash FROM admins WHERE email=$1", [identity.toLowerCase()])
        : await db.query("SELECT customer_id,email,password_hash FROM customers WHERE customer_id=$1 OR email=$1", [identity.includes("@") ? identity.toLowerCase() : identity]);
      const user = result.rows[0];
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        await recordAuthFailure(db, `login-${role}`, ip);
        throw new HttpError(401, "Email/customer ID or password is incorrect.");
      }
      await clearAuthFailures(db, `login-${role}`, ip);
      const name = user.email;
      const newSession = {
        role,
        id: role === "admin" ? user.id : user.customer_id,
        customerId: role === "customer" ? user.customer_id : null,
        name,
        email: user.email,
        csrf: randomBytes(24).toString("base64url")
      };
      writeSession(res, newSession);
      return sendJson(res, 200, { ok: true, session: { role, name, email: user.email, customerId: newSession.customerId }, csrf: newSession.csrf });
    }

    if (resource === "auth" && subresource === "logout" && method === "POST") {
      requireSameOrigin(req);
      requireCsrf(req, session);
      clearSession(res);
      return sendJson(res, 200, { ok: true });
    }

    if (resource === "auth" && subresource === "recover" && method === "POST") {
      requireSameOrigin(req);
      requireCsrf(req, session);
      const data = bodyOf(req);
      const identity = String(data.identity || "").trim();
      const recoveryCode = String(data.recovery_code || "").trim();
      const password = String(data.password || "");
      const confirm = String(data.password_confirm || "");
      if (password.length < 8) throw new HttpError(422, "New password must contain at least 8 characters.");
      if (password !== confirm) throw new HttpError(422, "Passwords do not match.");
      const ip = getClientIp(req);
      if (await authIsLocked(db, "recover", ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
      const result = await db.query(
        "SELECT customer_id,recovery_hash FROM customers WHERE customer_id=$1 OR email=$1",
        [identity.includes("@") ? identity.toLowerCase() : identity]
      );
      const user = result.rows[0];
      if (!user || !(await verifyPassword(recoveryCode, user.recovery_hash))) {
        await recordAuthFailure(db, "recover", ip);
        throw new HttpError(401, "Account details or recovery code are incorrect.");
      }
      await db.query("UPDATE customers SET password_hash=$1 WHERE customer_id=$2", [await hashPassword(password), user.customer_id]);
      await clearAuthFailures(db, "recover", ip);
      return sendJson(res, 200, { ok: true, customerId: user.customer_id });
    }

    if (resource === "reports" && method === "POST" && !subresource) {
      requireSameOrigin(req);
      requireCsrf(req, session);
      const data = bodyOf(req);
      const videoId = Number(data.video_id);
      const reason = String(data.reason || "");
      const details = String(data.details || "").trim();
      if (!Number.isSafeInteger(videoId) || videoId < 1) throw new HttpError(422, "Choose a valid video.");
      if (!reasons.has(reason)) throw new HttpError(422, "Choose a report reason.");
      if (details.length > 500) throw new HttpError(422, "Details must be 500 characters or fewer.");
      const reporterHash = hashIp(getClientIp(req), "report");
      const result = await db.query(
        `INSERT INTO video_reports(video_id,reporter_hash,reason,details)
         VALUES($1,$2,$3,$4) ON CONFLICT(video_id,reporter_hash) DO NOTHING RETURNING id`,
        [videoId, reporterHash, reason, details]
      );
      if (!result.rowCount) throw new HttpError(409, "A report for this video has already been sent from this network.");
      return sendJson(res, 201, { ok: true });
    }

    if (resource === "admin") {
      requireAdmin(session);
      if (subresource === "dashboard" && method === "GET") {
        const [videos, customers, reports] = await Promise.all([
          db.query("SELECT id,title,category,video_url,thumb_url,views,created_at FROM videos ORDER BY created_at DESC,id DESC"),
          db.query("SELECT COUNT(*)::int AS count FROM customers"),
          db.query("SELECT COUNT(*) FILTER(WHERE status='pending')::int AS pending,COUNT(*)::int AS total FROM video_reports")
        ]);
        return sendJson(res, 200, { videos: videos.rows, customers: customers.rows[0].count, reports: reports.rows[0] });
      }
      if (subresource === "customers" && method === "GET") {
        const users = await db.query("SELECT customer_id,email,created_at FROM customers ORDER BY created_at DESC");
        return sendJson(res, 200, { customers: users.rows });
      }
      if (subresource === "reports" && method === "GET") {
        const reports = await db.query(
          `SELECT r.id,r.video_id,r.reason,r.details,r.status,r.created_at,v.title AS video_title
           FROM video_reports r LEFT JOIN videos v ON v.id=r.video_id
           ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.created_at DESC`
        );
        return sendJson(res, 200, { reports: reports.rows });
      }
      if (subresource === "reports" && third && method === "PATCH") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        const status = String(bodyOf(req).status || "");
        if (!["pending", "reviewed", "rejected"].includes(status)) throw new HttpError(422, "Choose a valid report status.");
        const updated = await db.query(
          "UPDATE video_reports SET status=$1,reviewed_at=NOW() WHERE id=$2 RETURNING id",
          [status, third]
        );
        if (!updated.rowCount) throw new HttpError(404, "Report not found.");
        return sendJson(res, 200, { ok: true });
      }
      if (subresource === "settings" && method === "GET") {
        return sendJson(res, 200, { settings: await getSettings(db) });
      }
      if (subresource === "settings" && method === "PUT") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        const data = bodyOf(req);
        const siteName = String(data.site_name || "").trim();
        if (!siteName || siteName.length > 100) throw new HttpError(422, "Site name is required and must be under 100 characters.");
        const values = { site_name: siteName };
        for (const key of ["logo_url", "cover_url"]) {
          const value = String(data[key] || "").trim();
          if (value && !validHttpsUrl(value)) throw new HttpError(422, `${key} must be an HTTPS URL.`);
          values[key] = value;
        }
        for (let slot = 1; slot <= 4; slot++) {
          const value = String(data[`ad_slot_${slot}`] || "");
          if (value.length > 16000) throw new HttpError(422, "Each ad code must be 16,000 characters or fewer.");
          values[`ad_slot_${slot}`] = value;
        }
        for (const [key, value] of Object.entries(values)) {
          await db.query(
            "INSERT INTO settings(setting_key,setting_value) VALUES($1,$2) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value",
            [key, value]
          );
        }
        return sendJson(res, 200, { ok: true });
      }
      if (subresource === "customers" && third && method === "PATCH") {
        requireSameOrigin(req);
        requireCsrf(req, session);
        const password = String(bodyOf(req).password || "");
        if (password.length < 8) throw new HttpError(422, "Password must contain at least 8 characters.");
        const update = await db.query(
          "UPDATE customers SET password_hash=$1 WHERE customer_id=$2 RETURNING customer_id",
          [await hashPassword(password), third]
        );
        if (!update.rowCount) throw new HttpError(404, "Customer not found.");
        return sendJson(res, 200, { ok: true });
      }
    }

    if (resource === "videos" && method === "POST" && !subresource) {
      requireSameOrigin(req);
      requireCsrf(req, session);
      requireAdmin(session);
      const video = validateVideo(bodyOf(req));
      const result = await db.query(
        `INSERT INTO videos(title,category,description,video_url,thumb_url)
         VALUES($1,$2,$3,$4,$5)
         RETURNING id,title,category,description,video_url,thumb_url,views,created_at`,
        [video.title, video.category, video.description, video.videoUrl, video.thumbUrl]
      );
      return sendJson(res, 201, { video: result.rows[0] });
    }

    return sendJson(res, 404, { error: "API route not found." });
  } catch (error) {
    const safe = safeError(error);
    return sendJson(res, safe.status, { error: safe.message });
  }
}

import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const { Pool } = pg;
const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "bh_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

let pool;
let schemaPromise;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new HttpError(503, "Connect a PostgreSQL database to this Vercel project first.");
  }
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
      ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
    });
  }
  return pool;
}

export async function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const db = getPool();
      await db.query(`
        CREATE TABLE IF NOT EXISTS admins (
          id BIGSERIAL PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS customers (
          id BIGSERIAL PRIMARY KEY,
          customer_id TEXT NOT NULL UNIQUE,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          recovery_hash TEXT NOT NULL,
          recovery_attempts INTEGER NOT NULL DEFAULT 0,
          recovery_locked_until BIGINT NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS videos (
          id BIGSERIAL PRIMARY KEY,
          title TEXT NOT NULL,
          category TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          video_url TEXT NOT NULL,
          thumb_url TEXT NOT NULL DEFAULT '',
          views BIGINT NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS settings (
          setting_key TEXT PRIMARY KEY,
          setting_value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS video_views (
          video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
          viewer_hash CHAR(64) NOT NULL,
          viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (video_id, viewer_hash)
        );
        CREATE TABLE IF NOT EXISTS video_reports (
          id BIGSERIAL PRIMARY KEY,
          video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
          reporter_hash CHAR(64) NOT NULL,
          reason TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          reviewed_at TIMESTAMPTZ,
          UNIQUE (video_id, reporter_hash)
        );
        CREATE TABLE IF NOT EXISTS auth_attempts (
          action TEXT NOT NULL,
          fingerprint CHAR(64) NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          locked_until BIGINT NOT NULL DEFAULT 0,
          PRIMARY KEY (action, fingerprint)
        );
        CREATE INDEX IF NOT EXISTS videos_created_at_idx ON videos(created_at DESC);
        CREATE INDEX IF NOT EXISTS reports_status_created_idx ON video_reports(status, created_at DESC);
      `);
      await db.query(
        "INSERT INTO settings(setting_key,setting_value) VALUES('site_name','Bangla Hub') ON CONFLICT(setting_key) DO NOTHING"
      );
      await db.query(
        "INSERT INTO settings(setting_key,setting_value) VALUES('view_hash_key',$1) ON CONFLICT(setting_key) DO NOTHING",
        [randomBytes(32).toString("hex")]
      );
      const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
      const adminPassword = process.env.ADMIN_PASSWORD;
      if (adminEmail && adminPassword) {
        if (adminPassword.length < 12) throw new HttpError(500, "ADMIN_PASSWORD must contain at least 12 characters.");
        const existing = await db.query("SELECT 1 FROM admins LIMIT 1");
        if (existing.rowCount === 0) {
          await db.query(
            "INSERT INTO admins(email,password_hash) VALUES($1,$2) ON CONFLICT(email) DO NOTHING",
            [adminEmail, await hashPassword(adminPassword)]
          );
        }
      }
    })().catch((error) => {
      schemaPromise = undefined;
      throw error;
    });
  }
  return schemaPromise;
}

export async function hashPassword(value) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(value, salt, 64);
  return `${salt}:${Buffer.from(derived).toString("hex")}`;
}

export async function verifyPassword(value, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, hash] = stored.split(":");
  const derived = Buffer.from(await scrypt(value, salt, 64));
  const expected = Buffer.from(hash, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) throw new HttpError(503, "Set SESSION_SECRET to a random value of at least 32 characters.");
  return value;
}

function sign(value) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || "").split(";");
  const entry = cookies.find((item) => item.trim().startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.trim().slice(name.length + 1)) : "";
}

function newSession() {
  return { role: "guest", id: null, name: null, email: null, csrf: randomBytes(24).toString("base64url"), exp: 0 };
}

export function readSession(req) {
  const raw = cookieValue(req, SESSION_COOKIE);
  if (!raw) return newSession();
  const dot = raw.lastIndexOf(".");
  if (dot < 1) return newSession();
  const body = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const expected = sign(body);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return newSession();
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return newSession();
    return data;
  } catch {
    return newSession();
  }
}

export function writeSession(res, session) {
  const body = Buffer.from(JSON.stringify({
    ...session,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS
  })).toString("base64url");
  const value = `${body}.${sign(body)}`;
  const secure = process.env.VERCEL ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`);
}

export function clearSession(res) {
  const secure = process.env.VERCEL ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=0`);
}

export function requireCsrf(req, session) {
  if (!session.csrf || req.headers["x-csrf-token"] !== session.csrf) {
    throw new HttpError(403, "Session expired. Refresh the page and try again.");
  }
}

export function requireSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Invalid request origin.");
  }
  if (originHost !== req.headers.host) throw new HttpError(403, "Cross-site request blocked.");
}

export function requireAdmin(session) {
  if (session.role !== "admin") throw new HttpError(403, "Administrator login required.");
}

export function requireCustomer(session) {
  if (session.role !== "customer") throw new HttpError(401, "Customer login required.");
}

export function getClientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || String(req.headers["x-real-ip"] || "unknown");
}

export function hashIp(ip, purpose = "view") {
  return createHmac("sha256", process.env.SESSION_SECRET || "missing-secret")
    .update(`${purpose}\0${ip}`)
    .digest("hex");
}

export async function authIsLocked(db, action, ip) {
  const fingerprint = hashIp(ip, `auth-${action}`);
  const result = await db.query(
    "SELECT locked_until FROM auth_attempts WHERE action=$1 AND fingerprint=$2",
    [action, fingerprint]
  );
  return Number(result.rows[0]?.locked_until || 0) > Math.floor(Date.now() / 1000);
}

export async function recordAuthFailure(db, action, ip) {
  const fingerprint = hashIp(ip, `auth-${action}`);
  await db.query(
    `INSERT INTO auth_attempts(action,fingerprint,attempts,locked_until)
     VALUES($1,$2,1,0)
     ON CONFLICT(action,fingerprint) DO UPDATE SET
       attempts=CASE WHEN auth_attempts.locked_until>EXTRACT(EPOCH FROM NOW())::BIGINT
         THEN auth_attempts.attempts ELSE auth_attempts.attempts+1 END,
       locked_until=CASE WHEN auth_attempts.locked_until>EXTRACT(EPOCH FROM NOW())::BIGINT
         THEN auth_attempts.locked_until
         WHEN auth_attempts.attempts+1>=5 THEN EXTRACT(EPOCH FROM NOW())::BIGINT+900
         ELSE 0 END`,
    [action, fingerprint]
  );
}

export async function clearAuthFailures(db, action, ip) {
  const fingerprint = hashIp(ip, `auth-${action}`);
  await db.query("DELETE FROM auth_attempts WHERE action=$1 AND fingerprint=$2", [action, fingerprint]);
}

export function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}

export function bodyOf(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try {
    return JSON.parse(String(req.body || "{}"));
  } catch {
    throw new HttpError(400, "Invalid JSON request.");
  }
}

export function allowedVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /\.(mp4|webm|ogg|ogv)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function safeError(error) {
  if (error instanceof HttpError) return { status: error.status, message: error.message };
  console.error(error);
  return { status: 500, message: "Something went wrong. Check the Vercel function logs." };
}

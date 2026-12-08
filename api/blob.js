import { handleUpload } from "@vercel/blob/client";
import {
  HttpError,
  ensureSchema,
  getPool,
  readSession,
  requireAdmin,
  requireSameOrigin,
  safeError,
  sendJson
} from "./lib.js";

const videoTypes = ["video/mp4", "video/webm", "video/ogg"];
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const categories = new Set(["Movie", "Series", "Viral"]);

function parsePayload(value) {
  let payload;
  try {
    payload = JSON.parse(value || "{}");
  } catch {
    throw new HttpError(400, "Invalid upload metadata.");
  }
  if (payload.type === "video") {
    payload.title = String(payload.title || "").trim();
    payload.category = String(payload.category || "");
    payload.description = String(payload.description || "").trim();
    payload.thumb_url = String(payload.thumb_url || "").trim();
    if (!payload.title || payload.title.length > 255) throw new HttpError(422, "Enter a video title under 255 characters.");
    if (!categories.has(payload.category)) throw new HttpError(422, "Choose a valid category.");
    if (payload.description.length > 10000) throw new HttpError(422, "Description is too long.");
    if (payload.thumb_url) {
      try {
        if (new URL(payload.thumb_url).protocol !== "https:") throw new Error();
      } catch {
        throw new HttpError(422, "Thumbnail must be an HTTPS URL.");
      }
    }
    if (payload.video_id !== undefined &&
        (!Number.isSafeInteger(Number(payload.video_id)) || Number(payload.video_id) < 1)) {
      throw new HttpError(422, "Invalid video identifier.");
    }
    return payload;
  }
  if (payload.type === "setting" && ["logo_url", "cover_url"].includes(payload.key)) return payload;
  throw new HttpError(422, "Unsupported upload type.");
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  try {
    await ensureSchema();
    const body = req.body && typeof req.body === "object" ? req.body : JSON.parse(String(req.body || "{}"));
    const response = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (_pathname, clientPayload) => {
        requireSameOrigin(req);
        const session = readSession(req);
        requireAdmin(session);
        const payload = parsePayload(clientPayload);
        if (payload.csrf !== session.csrf) throw new HttpError(403, "Session expired. Refresh the page and try again.");
        return {
          allowedContentTypes: payload.type === "video" ? videoTypes : imageTypes,
          maximumSizeInBytes: payload.type === "video" ? 500 * 1024 * 1024 : 8 * 1024 * 1024,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify(payload)
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const payload = parsePayload(tokenPayload);
        const db = getPool();
        if (payload.type === "video") {
          if (payload.video_id) {
            const result = await db.query(
              `UPDATE videos SET title=$1,category=$2,description=$3,video_url=$4,
               thumb_url=CASE WHEN $5='' THEN thumb_url ELSE $5 END
               WHERE id=$6 RETURNING id`,
              [payload.title, payload.category, payload.description, blob.url, payload.thumb_url, payload.video_id]
            );
            if (!result.rowCount) throw new Error("Video not found for upload completion.");
          } else {
            await db.query(
              "INSERT INTO videos(title,category,description,video_url,thumb_url) VALUES($1,$2,$3,$4,$5)",
              [payload.title, payload.category, payload.description, blob.url, payload.thumb_url]
            );
          }
        } else {
          await db.query(
            "INSERT INTO settings(setting_key,setting_value) VALUES($1,$2) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value",
            [payload.key, blob.url]
          );
        }
      }
    });
    return sendJson(res, 200, response);
  } catch (error) {
    const safe = safeError(error);
    return sendJson(res, safe.status, { error: safe.message });
  }
}

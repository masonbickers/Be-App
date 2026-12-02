export const CREATE_DESTINATIONS = Object.freeze([
  Object.freeze({ key: "post", label: "Post", route: "/record/post", icon: "file-text" }),
  Object.freeze({ key: "photos", label: "Photos", route: "/record/photos", icon: "image" }),
  Object.freeze({ key: "manual", label: "Manual Activity", route: "/record/manual-activity", icon: "activity" }),
]);

const CREATE_ROUTE_KEYS = new Set(CREATE_DESTINATIONS.map(({ route }) => route.split("/").pop()));

export function isCreateDestinationRoute(segments = []) {
  return segments?.[0] === "(protected)" && segments?.[1] === "record" && CREATE_ROUTE_KEYS.has(segments?.[2]);
}

export function mergePhotoUris(current = [], selected = [], limit = 6) {
  return [...new Set([...(Array.isArray(current) ? current : []), ...(Array.isArray(selected) ? selected : [])].filter(Boolean))]
    .slice(0, Math.max(0, limit));
}

export function mergePhotoAssets(current = [], selected = [], limit = 6) {
  const merged = [];
  const seen = new Set();
  for (const asset of [...current, ...selected]) {
    if (!asset?.uri || seen.has(asset.uri)) continue;
    seen.add(asset.uri);
    merged.push(asset);
    if (merged.length >= Math.max(0, limit)) break;
  }
  return merged;
}

const PHOTO_MIME_BY_EXTENSION = Object.freeze({
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  heif: "image/heif",
  webp: "image/webp",
});

function imageExtension(value) {
  return String(value || "")
    .split(/[?#]/)[0]
    .match(/\.([a-z0-9]+)$/i)?.[1]
    ?.toLowerCase();
}

function mimeExtension(value) {
  const cleanMime = String(value || "").toLowerCase();
  return cleanMime.startsWith("image/")
    ? cleanMime.split("/")[1]?.split(";")[0]
    : "";
}

export function inferPhotoUploadMetadata({ uri, mimeType, fileName, blobType } = {}) {
  const candidate = mimeExtension(mimeType)
    || imageExtension(fileName)
    || mimeExtension(blobType)
    || imageExtension(uri);
  const extension = candidate === "jpeg" ? "jpg" : candidate;

  if (extension && PHOTO_MIME_BY_EXTENSION[extension]) {
    return { extension, contentType: PHOTO_MIME_BY_EXTENSION[extension] };
  }
  return { extension: "jpg", contentType: "image/jpeg" };
}

function numeric(value) {
  const result = Number(String(value ?? "").trim());
  return Number.isFinite(result) ? result : NaN;
}

export function validateManualActivity({
  title,
  activityType,
  durationMinutes,
  distanceKm,
  startedAt,
  nowMs = Date.now(),
} = {}) {
  const errors = {};
  const duration = numeric(durationMinutes);
  const distance = numeric(distanceKm || 0);
  const startedAtMs = startedAt instanceof Date ? startedAt.getTime() : NaN;

  if (!String(title || "").trim()) errors.title = "Add an activity title.";
  if (!String(activityType || "").trim()) errors.activityType = "Choose an activity type.";
  if (!(duration > 0)) errors.durationMinutes = "Enter a duration greater than zero.";
  if (!Number.isFinite(distance) || distance < 0) errors.distanceKm = "Distance cannot be negative.";
  if (!Number.isFinite(startedAtMs)) errors.startedAt = "Choose a valid date and time.";
  else if (startedAtMs > nowMs) errors.startedAt = "Activity date cannot be in the future.";

  return errors;
}

export function formatManualPace({ durationMinutes, distanceKm } = {}) {
  const duration = numeric(durationMinutes);
  const distance = numeric(distanceKm);
  if (!(duration > 0) || !(distance > 0)) return "— /km";
  const paceMinutes = duration / distance;
  const wholeMinutes = Math.floor(paceMinutes);
  const seconds = Math.round((paceMinutes - wholeMinutes) * 60);
  const normalizedMinutes = seconds === 60 ? wholeMinutes + 1 : wholeMinutes;
  const normalizedSeconds = seconds === 60 ? 0 : seconds;
  return `${normalizedMinutes}:${String(normalizedSeconds).padStart(2, "0")} /km`;
}

export function buildManualActivityPayload({
  title,
  notes,
  privateNotes,
  activityType,
  activityTag,
  perceivedEffort,
  effortRatingNumeric,
  visibility,
  hiddenDetails,
  muted,
  durationMinutes,
  distanceKm,
  startedAt,
  photoUrls = [],
  nowMs = Date.now(),
  platform = "unknown",
} = {}) {
  const cleanTitle = String(title || "").trim();
  const cleanNotes = String(notes || "").trim();
  const cleanType = String(activityType || "").trim();
  const duration = numeric(durationMinutes);
  const distance = numeric(distanceKm || 0);
  const photos = Array.isArray(photoUrls) ? photoUrls.filter(Boolean) : [];
  const cleanHiddenDetails = Array.isArray(hiddenDetails)
    ? [...new Set(hiddenDetails.filter((key) => ["duration", "distance", "pace", "startTime"].includes(key)))]
    : [];

  return {
    source: "manual",
    provider: "manual",
    title: cleanTitle,
    name: cleanTitle,
    description: cleanNotes,
    note: cleanNotes,
    notes: cleanNotes,
    type: cleanType,
    activityType: cleanType,
    sport_type: cleanType,
    startDate: startedAt,
    startDateMs: startedAt.getTime(),
    actualStartedAtMs: startedAt.getTime(),
    durationSeconds: Math.round(duration * 60),
    durationMs: Math.round(duration * 60 * 1000),
    movingTimeMin: duration,
    distanceKm: distance,
    distanceMeters: Math.round(distance * 1000),
    photoUrls: photos,
    thumbnail: photos[0] || "",
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    platform,
    ...(privateNotes !== undefined ? { privateNotes: String(privateNotes || "").trim() } : {}),
    ...(activityTag !== undefined ? { activityTag: String(activityTag || "").trim() } : {}),
    ...(perceivedEffort !== undefined ? { perceivedEffort: String(perceivedEffort || "").trim() } : {}),
    ...(effortRatingNumeric !== undefined ? { effortRatingNumeric: Number(effortRatingNumeric) || 0 } : {}),
    visibility: visibility === "public" ? "public" : "private",
    ...(hiddenDetails !== undefined ? { hiddenDetails: cleanHiddenDetails } : {}),
    ...(muted !== undefined ? { muted: Boolean(muted) } : {}),
  };
}

export function buildManualFeedSummary({
  activityType,
  durationMinutes,
  distanceKm,
  hiddenDetails = [],
} = {}) {
  const hidden = new Set(Array.isArray(hiddenDetails) ? hiddenDetails : []);
  const distance = numeric(distanceKm || 0);
  const parts = [String(activityType || "Activity").trim() || "Activity"];
  if (!hidden.has("duration") && numeric(durationMinutes) > 0) {
    parts.push(`${numeric(durationMinutes)} min`);
  }
  if (!hidden.has("distance") && distance > 0) {
    parts.push(`${distance.toFixed(2)} km`);
  }
  if (!hidden.has("pace") && distance > 0 && numeric(durationMinutes) > 0) {
    parts.push(formatManualPace({ durationMinutes, distanceKm }));
  }
  return parts.join(" • ");
}

export function buildFeedPostPayload({ title, body, photoUrls = [], user, nowMs = Date.now() } = {}) {
  const photos = Array.isArray(photoUrls) ? photoUrls.filter(Boolean) : [];
  return {
    type: "post",
    title: String(title || "").trim(),
    meta: String(body || "").trim(),
    thumbnail: photos[0] || "",
    photoUrls: photos,
    likeCount: 0,
    uid: user?.uid || "",
    userName: user?.displayName || user?.email?.split("@")[0] || "User",
    userPhoto: user?.photoURL || "",
    createdAtMs: nowMs,
  };
}

export const MAX_SONG_NAME_LENGTH = 200;

export const APPLE_IMAGE_HOST_SUFFIXES = [".mzstatic.com"] as const;
export const YOUTUBE_IMAGE_HOST_SUFFIXES = [
  ".googleusercontent.com",
  ".ytimg.com",
  ".ggpht.com",
] as const;

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export type SongNameValidationResult =
  | { ok: true; value: string }
  | { ok: false; reason: "empty" | "too_long" | "control_chars" };

export function normalizeSongNameInput(raw: string): SongNameValidationResult {
  if (CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, reason: "control_chars" };
  }
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (collapsed === "") {
    return { ok: false, reason: "empty" };
  }
  if (collapsed.length > MAX_SONG_NAME_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, value: collapsed };
}

export function isValidYouTubeVideoId(value: string): boolean {
  return YOUTUBE_VIDEO_ID_RE.test(value);
}

export function isAllowedHttpsHost(
  hostname: string,
  allowedHostSuffixes: readonly string[]
): boolean {
  const lower = hostname.toLowerCase();
  return allowedHostSuffixes.some((entry) => {
    const normalized = entry.toLowerCase();
    if (normalized.startsWith(".")) {
      return lower.endsWith(normalized) && lower.length > normalized.length;
    }
    return lower === normalized;
  });
}

export function sanitizeHttpsImageUrl(
  rawUrl: string,
  allowedHostSuffixes: readonly string[]
): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return "";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:") {
    return "";
  }
  if (!isAllowedHttpsHost(parsed.hostname, allowedHostSuffixes)) {
    return "";
  }
  return parsed.toString();
}

export function sanitizeAppleArtistDirectUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return "";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === "music.apple.com" &&
    parsed.pathname.startsWith("/us/artist/")
  ) {
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  }
  return "";
}

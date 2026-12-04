import { errors } from "../errors/app-error.js";
import type { ValidatedBoardUrl } from "../types/pinterest.types.js";

/** Board extraction always runs against this canonical host. */
export const CANONICAL_BOARD_HOST = "www.pinterest.com";

/**
 * Exact-match allowlist of approved Pinterest board hostnames.
 * Regional hosts are accepted on input and canonicalized to
 * CANONICAL_BOARD_HOST, so outbound requests only ever target one host.
 * Verified 2026-12: regional hosts 308-redirect to their XX.pinterest.com
 * equivalent, which serves the same board paths.
 */
const COUNTRY_DOMAINS = [
  "pinterest.at",
  "pinterest.ca",
  "pinterest.ch",
  "pinterest.cl",
  "pinterest.co.kr",
  "pinterest.co.uk",
  "pinterest.com.au",
  "pinterest.com.mx",
  "pinterest.de",
  "pinterest.dk",
  "pinterest.es",
  "pinterest.fr",
  "pinterest.ie",
  "pinterest.it",
  "pinterest.jp",
  "pinterest.nl",
  "pinterest.no",
  "pinterest.pl",
  "pinterest.pt",
  "pinterest.ru",
  "pinterest.se",
] as const;

const APPROVED_BOARD_HOSTNAMES: ReadonlySet<string> = new Set([
  "pinterest.com",
  "www.pinterest.com",
  ...COUNTRY_DOMAINS.flatMap((d) => [d, `www.${d}`]),
]);

/** Regional subdomains Pinterest controls entirely, e.g. uk.pinterest.com. */
const REGIONAL_SUBDOMAIN_PATTERN = /^[a-z]{2}\.pinterest\.com$/;

/**
 * Approved hosts for media downloads. Populated from what the extraction
 * provider actually returned — clients never supply media hosts.
 */
const APPROVED_MEDIA_HOSTNAMES: ReadonlySet<string> = new Set(["i.pinimg.com"]);

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,50}$/;
const BOARD_SLUG_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/** First path segments Pinterest reserves for non-board routes. */
const RESERVED_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  "pin",
  "search",
  "ideas",
  "today",
  "explore",
  "business",
  "settings",
  "login",
  "signup",
  "about",
  "category",
  "feed",
]);

export function isApprovedBoardHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    APPROVED_BOARD_HOSTNAMES.has(host) || REGIONAL_SUBDOMAIN_PATTERN.test(host)
  );
}

export function isApprovedMediaHostname(hostname: string): boolean {
  return APPROVED_MEDIA_HOSTNAMES.has(hostname.toLowerCase());
}

/**
 * Validate and normalize a user-supplied Pinterest board URL.
 * Throws AppError(INVALID_BOARD_URL | UNSUPPORTED_BOARD_URL).
 * The feed URL is constructed from validated components only —
 * never concatenated from the raw input string.
 */
export function validateBoardUrl(input: string): ValidatedBoardUrl {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw errors.invalidBoardUrl();
  }

  let raw = input.trim();
  if (raw.length > 2048) {
    throw errors.invalidBoardUrl("The URL is too long.");
  }
  // Normalize: accept scheme-less input users commonly paste.
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    raw = `https://${raw}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw errors.invalidBoardUrl();
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw errors.unsupportedBoardUrl("Only http(s) Pinterest URLs are supported.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw errors.unsupportedBoardUrl("Credentials in the URL are not allowed.");
  }
  if (parsed.port !== "") {
    throw errors.unsupportedBoardUrl("Custom ports are not supported.");
  }
  if (!isApprovedBoardHostname(parsed.hostname)) {
    throw errors.unsupportedBoardUrl("The hostname is not an approved Pinterest domain.");
  }

  // Path must be exactly /{username}/{board-slug} (trailing slash optional).
  const segments = parsed.pathname.split("/").filter((s) => s.length > 0);
  if (segments.length !== 2) {
    throw errors.unsupportedBoardUrl(
      "Only board URLs of the form pinterest.com/username/board-name are supported.",
    );
  }

  const [usernameRaw, slugRaw] = segments as [string, string];
  let username: string;
  let boardSlug: string;
  try {
    username = decodeURIComponent(usernameRaw);
    boardSlug = decodeURIComponent(slugRaw);
  } catch {
    throw errors.invalidBoardUrl("The URL path is malformed.");
  }

  if (!USERNAME_PATTERN.test(username)) {
    throw errors.unsupportedBoardUrl("The username segment is not a valid Pinterest username.");
  }
  if (!BOARD_SLUG_PATTERN.test(boardSlug)) {
    throw errors.unsupportedBoardUrl("The board-name segment is not a valid Pinterest board slug.");
  }
  if (RESERVED_FIRST_SEGMENTS.has(username.toLowerCase())) {
    throw errors.unsupportedBoardUrl("This URL is not a board URL.");
  }

  const canonicalUrl = `https://${CANONICAL_BOARD_HOST}/${encodeURIComponent(username)}/${encodeURIComponent(boardSlug)}`;
  const feedUrl = `${canonicalUrl}.rss`;

  return { canonicalUrl, username, boardSlug, feedUrl, hostname: CANONICAL_BOARD_HOST };
}

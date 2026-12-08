import type { Gaxios, GaxiosResponse } from "gaxios";

/** The metadata server, as Cloud Run names it. Never read from the environment (ADR-0158 Decision 1). */
export const METADATA_SERVER_ORIGIN = "http://metadata.google.internal";

const ACCOUNT_PATH = "/computeMetadata/v1/instance/service-accounts/default";
const TOKEN_PATH = `${ACCOUNT_PATH}/token`;

/**
 * The milliseconds the request for a token is given to be answered in full. A
 * setting of gaxios's own, which keeps the deadline; none is written here
 * (ADR-0158 Decision 4).
 */
export const GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS = 3_000;

/**
 * How long before its end a token is asked for again: less than the five
 * minutes in which the metadata server hands back the token it already holds,
 * so each new request brings a new token. Compared with the clock, it ends
 * nothing (ADR-0158 Decision 3).
 */
export const GOOGLE_CLOUD_STORAGE_TOKEN_MARGIN_MS = 240_000;

/** RFC 6750's b64token: nothing a header could be split by. */
const BEARER_TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;

/** The token of the service account the process runs as, for Cloud Storage's requests. */
export interface AccessToken {
  /**
   * A token to send now, or `null` when none can be had. Nothing the metadata
   * server or the network does makes it reject; only a clock that throws can.
   */
  get(): Promise<string | null>;
  /** Forgets `token` if it is the one held: the store answered it `401`. */
  drop(token: string): void;
}

interface Held {
  readonly token: string;
  readonly renewAt: number;
  readonly endsAt: number;
}

/** An answer's text when the metadata server gave it: `200` with its flavor; anything else, such as a proxy, `null`. */
function textOf(answer: GaxiosResponse<unknown>): string | null {
  if (answer.status !== 200 || answer.headers.get("metadata-flavor") !== "Google") return null;
  return typeof answer.data === "string" ? answer.data : null;
}

/** The token a text holds and its seconds left (`expires_in`), or `null` when the text is not one. It may throw. */
function tokenOf(text: string | null): { readonly token: string; readonly seconds: number } | null {
  const parsed: unknown = text === null ? null : JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) return null;
  const { access_token: token, token_type: type, expires_in: seconds } = parsed as Record<string, unknown>;
  if (
    typeof token !== "string" ||
    !BEARER_TOKEN.test(token) ||
    typeof type !== "string" ||
    type.toLowerCase() !== "bearer" ||
    typeof seconds !== "number" ||
    !Number.isSafeInteger(seconds) ||
    seconds <= 0
  ) {
    return null;
  }
  return { token, seconds };
}

/** The token an answer holds, timed from when it was asked for, or `null` when the answer is not one. */
function heldFrom(answer: GaxiosResponse<unknown>, askedAt: number): Held | null {
  const read = tokenOf(textOf(answer));
  if (read === null) return null;
  const { token, seconds } = read;
  const endsAt = askedAt + seconds * 1000;
  // A token shorter-lived than twice the margin is kept for half its life.
  return { token, endsAt, renewAt: endsAt - Math.min(GOOGLE_CLOUD_STORAGE_TOKEN_MARGIN_MS, (seconds * 1000) / 2) };
}

/**
 * The metadata server's token, asked for when a request first needs one and
 * again once it is due, one request at a time, never through a proxy (the
 * client's agents), never followed elsewhere, and never asked again on
 * failure. A token that is due is still sent while it lasts if its renewal
 * fails (ADR-0158).
 */
export function metadataAccessToken(http: Gaxios, origin: string, now: () => Date): AccessToken {
  const url = `${origin}${TOKEN_PATH}`;
  let held: Held | undefined;
  let asking: Promise<Held | null> | undefined;

  const ask = async (): Promise<Held | null> => {
    try {
      const askedAt = now().getTime();
      const answer = await http.request<unknown>({
        url,
        headers: { "metadata-flavor": "Google" },
        responseType: "text",
        timeout: GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS,
      });
      return heldFrom(answer, askedAt);
    } catch {
      // A transport's error carries the request it failed; nothing of it is kept.
      return null;
    }
  };

  return {
    async get() {
      if (held !== undefined && now().getTime() < held.renewAt) return held.token;
      asking ??= ask().then((fresh) => {
        asking = undefined;
        if (fresh !== null) held = fresh;
        return fresh;
      });
      const fresh = await asking;
      if (fresh !== null) return fresh.token;
      return held !== undefined && now().getTime() < held.endsAt ? held.token : null;
    },
    drop(token) {
      if (held?.token === token) held = undefined;
    },
  };
}

/** The words a token's scope is read as (plan section 4.6): three of Google's, or `other`. */
export const TOKEN_SCOPE_WORDS = [
  "devstorage.read_write",
  "devstorage.full_control",
  "cloud-platform",
  "other",
] as const;
export type TokenScopeWord = (typeof TOKEN_SCOPE_WORDS)[number];

/** A token's facts: its seconds left, and its scopes as words, `null` when the metadata server names none. */
export interface TokenFacts {
  readonly expiresInSeconds: number;
  readonly scopes: readonly TokenScopeWord[] | null;
}

/** What the metadata server answers at `path` under the default account, as the token is asked; else `null`. */
async function metadataText(http: Gaxios, origin: string, path: string): Promise<string | null> {
  try {
    const answer = await http.request<unknown>({
      url: `${origin}${ACCOUNT_PATH}${path}`,
      headers: { "metadata-flavor": "Google" },
      responseType: "text",
      timeout: GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS,
    });
    return textOf(answer);
  } catch {
    // A transport's error carries the request it failed; nothing of it is kept.
    return null;
  }
}

/**
 * The seconds left on the token the metadata server hands back, which is the
 * one it holds until five minutes of it remain (ADR-0158), and its scopes
 * (TK2, PT-11a4b), each asked of the metadata server as the token is: the
 * token never leaves this function, and
 * a scope is a listed word. `null` when no token is had; scopes `null` when
 * their path is not answered, which Cloud Run's contract does not list (F6).
 */
export async function metadataTokenFacts(http: Gaxios, origin: string): Promise<TokenFacts | null> {
  const text = await metadataText(http, origin, "/token");
  let token: ReturnType<typeof tokenOf>;
  try {
    token = tokenOf(text);
  } catch {
    // Not JSON: no token, and nothing of the text is kept.
    token = null;
  }
  if (token === null) return null;
  const listed = await metadataText(http, origin, "/scopes");
  const prefix = "https://www.googleapis.com/auth/";
  const scopes =
    listed === null
      ? null
      : listed
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "")
          .map((line) => TOKEN_SCOPE_WORDS.find((word) => word !== "other" && line === `${prefix}${word}`) ?? "other");
  return { expiresInSeconds: token.seconds, scopes };
}

/**
 * Whether the account the process runs as is `name`, by its email's part
 * before the `@` (TK1, S18); `null` when the email is not answered. The email
 * never leaves this function.
 */
export async function metadataAccountIs(http: Gaxios, origin: string, name: string): Promise<boolean | null> {
  const email = await metadataText(http, origin, "/email");
  if (email === null) return null;
  const at = email.lastIndexOf("@");
  return at > 0 && email.slice(0, at) === name;
}

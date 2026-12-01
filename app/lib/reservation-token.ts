// Checkout reservation tokens (SEC-04-D43). Shared by the checkout form and the
// server action, so both agree on the one accepted format: v2.<UUID version 8>.
//
// Legacy tokens were bare version 4 UUIDs, and some were publicly readable before
// SEC-04-D41. The version 8 marker means neither a legacy value nor that value
// behind a "v2." prefix is accepted. The format isn't a credential: an accepted
// token only matches a hold taken with exactly the same value.

const RESERVATION_TOKEN_RE =
  /^v2\.[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STORAGE_KEY = 'blg-reservation-token-v2';
const LEGACY_STORAGE_KEY = 'blg-reservation-token';
const ATTEMPT_STORAGE_KEY = 'blg-reservation-attempt';
// Written over a stored token or attempt that couldn't be removed. Neither valid token nor attempt.
const RETIRED_MARKER = 'retired';

/** The order this tab most recently created, and the token and payment behind it. */
export interface CheckoutAttempt {
  token: string;
  reference: string;
  paymentIntentId: string;
}

// Keep the same token and attempt across retries when browser storage is unavailable.
let inMemoryToken: string | null = null;
let inMemoryAttempt: CheckoutAttempt | null = null;
// Cleared tokens are never handed out again by this page, even if storage kept them.
const retiredTokens = new Set<string>();
// Tokens this page has read from or written to storage. If storage later can't be
// read, only one of these could be named by a stored attempt.
const tokensSeenInStorage = new Set<string>();

export function isReservationToken(value: string): boolean {
  return RESERVATION_TOKEN_RE.test(value);
}

function mintReservationToken(): string {
  // Position 14 is the UUID version digit; the other random digits are kept.
  const uuid = crypto.randomUUID();
  return `v2.${uuid.slice(0, 14)}8${uuid.slice(15)}`;
}

function usable(token: string | null): token is string {
  return token !== null && isReservationToken(token) && !retiredTokens.has(token);
}

/** A stable per-checkout token, so the buyer can re-claim their own hold on retry. */
export function getOrCreateReservationToken(): string {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (usable(stored)) {
      inMemoryToken = stored;
      tokensSeenInStorage.add(stored);
      return stored;
    }
    const token = usable(inMemoryToken) ? inMemoryToken : mintReservationToken();
    inMemoryToken = token;
    sessionStorage.setItem(STORAGE_KEY, token);
    tokensSeenInStorage.add(token);
    sessionStorage.removeItem(LEGACY_STORAGE_KEY);
    return token;
  } catch {
    if (!usable(inMemoryToken)) inMemoryToken = mintReservationToken();
    return inMemoryToken;
  }
}

/**
 * Forget this token once its checkout is known to be complete. Only this token is
 * affected: a newer checkout's token stays in place. Returns false if storage may
 * still hold it. This page still won't reuse it, but a later page load could.
 */
export function clearReservationToken(token: string): boolean {
  retiredTokens.add(token);
  if (inMemoryToken === token) inMemoryToken = null;
  try {
    if (sessionStorage.getItem(STORAGE_KEY) !== token) return true;
  } catch {
    return false; // Can't see what's stored, so nothing is overwritten.
  }
  try {
    sessionStorage.removeItem(STORAGE_KEY);
    if (sessionStorage.getItem(STORAGE_KEY) !== token) return true;
  } catch {
    // Fall through and try to overwrite it instead.
  }
  try {
    sessionStorage.setItem(STORAGE_KEY, RETIRED_MARKER);
    return sessionStorage.getItem(STORAGE_KEY) !== token;
  } catch {
    return false;
  }
}

/** Link this tab's token to the order and payment just created for it. */
export function rememberCheckoutAttempt(attempt: CheckoutAttempt): void {
  inMemoryAttempt = attempt;
  try {
    sessionStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(attempt));
    tokensSeenInStorage.add(attempt.token);
  } catch {
    // The in-memory copy is used, and an older stored attempt mustn't outlive it.
    try {
      sessionStorage.removeItem(ATTEMPT_STORAGE_KEY);
    } catch {
      // Storage is unavailable.
    }
  }
}

// The stored attempt, or null if there's none or it's malformed. Throws if storage can't be read.
function readStoredAttempt(): CheckoutAttempt | null {
  const raw = sessionStorage.getItem(ATTEMPT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as Partial<CheckoutAttempt>;
    if (typeof a?.token === 'string' && typeof a.reference === 'string' && typeof a.paymentIntentId === 'string') {
      return { token: a.token, reference: a.reference, paymentIntentId: a.paymentIntentId };
    }
  } catch {
    // Malformed: not an attempt.
  }
  return null;
}

export function readCheckoutAttempt(): CheckoutAttempt | null {
  if (inMemoryAttempt) return inMemoryAttempt;
  try {
    return readStoredAttempt();
  } catch {
    return null; // Storage is unavailable, and there's no in-memory copy.
  }
}

export function forgetCheckoutAttempt(): void {
  inMemoryAttempt = null;
  try {
    sessionStorage.removeItem(ATTEMPT_STORAGE_KEY);
  } catch {
    // Storage is unavailable, so only the in-memory copy existed.
  }
}

// Removes the stored attempt and returns true only if it verifiably can't name this
// token any more. Removal can throw or silently do nothing, so the result is read back.
function releaseStoredAttempt(token: string): boolean {
  const released = () => readStoredAttempt()?.token !== token;
  try {
    sessionStorage.removeItem(ATTEMPT_STORAGE_KEY);
  } catch {
    // Checked below.
  }
  try {
    if (released()) return true;
  } catch {
    // Unreadable. Storage that never held this token can't name it; otherwise unknown.
    return !tokensSeenInStorage.has(token);
  }
  try {
    sessionStorage.setItem(ATTEMPT_STORAGE_KEY, RETIRED_MARKER);
    return released();
  } catch {
    return false;
  }
}

/**
 * Call immediately before dispatching a submission. Supersedes the earlier attempt and
 * returns the token this submission must use: the same one, so the buyer can re-claim
 * their own hold, unless a stored attempt might still name it. An older payment return
 * could then retire that token mid-checkout, so the submission moves to a new one.
 */
export function beginCheckoutSubmission(): string {
  const token = getOrCreateReservationToken();
  inMemoryAttempt = null;
  if (releaseStoredAttempt(token)) return token;
  retiredTokens.add(token);
  if (inMemoryToken === token) inMemoryToken = null;
  return getOrCreateReservationToken();
}

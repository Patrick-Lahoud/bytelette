// Real accounts through Supabase. No library: the few calls we need go
// straight to the auth and REST endpoints, so the app still opens with no
// network. The session stays on the device. Bytelette has no passwords:
// sign-in and sign-up both use a short code sent to the email.

import { SUPABASE, EMAIL_CODE_MIN_LENGTH, EMAIL_CODE_MAX_LENGTH } from "./config.js?v=228";
import {
  SESSION_STORAGE_KEY,
  readSession,
  sessionUser,
  currentAccount,
  isSignedIn,
  announceSession
} from "./session.js?v=228";

const TIMEOUT = 12000;

// The persistent session key. Exported so the app can react when another tab
// signs out or replaces the session.
export { SESSION_STORAGE_KEY, sessionUser, currentAccount, isSignedIn };

// Supabase's default email OTP lasts one hour. The server still decides:
// this only helps us pick a clearer message when a code is clearly old.
const CODE_EXPIRY_MS = 60 * 60 * 1000;

// Keys from the removed password reset flow. Signing out still clears them.
const LEGACY_RESET_KEYS = ["bytelette.recovery.v1", "bytelette.recovery.pkce.v1", "bytelette.reset.notice.v1"];

function codeOk(token) {
  return /^\d+$/.test(token) && token.length >= EMAIL_CODE_MIN_LENGTH && token.length <= EMAIL_CODE_MAX_LENGTH;
}

/* ---------- the saved session ---------- */

function saveSession(value) {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(value));
    announceSession();
    return true;
  } catch {
    return false;
  }
}

function clearSession() {
  try {
    const had = localStorage.getItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SESSION_STORAGE_KEY);
    if (had) announceSession();
  } catch {
    /* storage can be blocked; the session just ends */
  }
}

function clearLegacyResetKeys() {
  try {
    LEGACY_RESET_KEYS.forEach((key) => {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    });
  } catch {
    /* nothing to clear */
  }
}

/* ---------- one small request helper ---------- */

export async function api(path, { method = "GET", body, token, extra } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(`${SUPABASE.url}${path}`, {
      method,
      headers: {
        apikey: SUPABASE.key,
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(extra || {})
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    // No network, or the request took too long.
    return { ok: false, status: 0, json: null, offline: true };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- plain words for errors ---------- */

function errorText(json) {
  if (!json) return "";
  return [json.error_code, json.msg, json.message, json.error_description, json.error].filter(Boolean).join(" ");
}

// Only a bad email address. "Email link is invalid" is a code error, not an
// email error.
function badEmail(raw) {
  return /unable to validate email|invalid email|invalid_email|invalid format/i.test(raw);
}

/* ---------- checks used by the screens ---------- */

export function emailOk(email) {
  const value = String(email).trim();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(value);
}

// Keep the page the visitor wanted before sign-in (for example Friends).
const NEXT_PAGE_KEY = "bytelette.afterauth.v1";
const NEXT_PAGE_RE = /^#\/(friends|path|account|categories|daily|category\/[a-z-]+|lesson\/[a-z-]+\/\d+)$/;

export function rememberNextPage(hash) {
  try {
    if (NEXT_PAGE_RE.test(hash || "")) sessionStorage.setItem(NEXT_PAGE_KEY, hash);
  } catch (err) {
    /* storage can be off */
  }
}

export function takeNextPage() {
  try {
    const value = sessionStorage.getItem(NEXT_PAGE_KEY) || "";
    sessionStorage.removeItem(NEXT_PAGE_KEY);
    return NEXT_PAGE_RE.test(value) ? value : "";
  } catch (err) {
    return "";
  }
}

/* ---------- the session, one shape for every way in ---------- */

function keepFrom(payload, name) {
  const user = payload.user || {};
  const session = {
    user_id: user.id || payload.user_id || "",
    email: user.email || "",
    name: (user.user_metadata && user.user_metadata.name) || name || "",
    access_token: payload.access_token || "",
    refresh_token: payload.refresh_token || "",
    expires_at: payload.expires_at || Math.floor(Date.now() / 1000) + (payload.expires_in || 3600)
  };
  saveSession(session);
  return session;
}

/* ---------- email code, sent by Supabase ---------- */

// Supabase's Magic Link email template must show {{ .Token }} to print the
// code. The request itself uses the built-in OTP endpoint. The same call
// signs in an old account and creates a new one, so the answer never says
// whether the email already has an account.
export async function requestEmailCode(email, { name } = {}) {
  const cleanEmail = String(email).trim().toLowerCase();
  if (!emailOk(cleanEmail)) return { ok: false, field: "email", message: "That email does not look right." };

  const body = { email: cleanEmail, create_user: true };
  const cleanName = String(name || "").trim();
  if (cleanName.length >= 2) body.data = { name: cleanName };

  const res = await api("/auth/v1/otp", {
    method: "POST",
    body
  });

  if (res.offline) return { ok: false, offline: true, message: "No connection. Check your network and try again." };
  if (res.status === 429) {
    return { ok: false, rateLimited: true, message: "Too many requests. Wait a minute, then try again." };
  }
  if (res.ok) return { ok: true };

  const raw = errorText(res.json);
  if (badEmail(raw)) {
    return { ok: false, field: "email", message: "That email does not look right." };
  }
  return { ok: false, message: "We could not send a code right now. Try again in a moment." };
}

async function saveName(token, name) {
  if (!token) return false;
  const res = await api("/auth/v1/user", {
    method: "PUT",
    token,
    body: { data: { name } }
  });
  return !!(res.ok && res.json && res.json.user_metadata && res.json.user_metadata.name === name);
}

export async function verifyEmailCode({ email, code, sentAt, name }) {
  const cleanEmail = String(email).trim().toLowerCase();
  const token = String(code || "").trim().replace(/\s+/g, "");
  if (!emailOk(cleanEmail)) return { ok: false, field: "email", message: "That email does not look right." };
  if (!codeOk(token)) return { ok: false, field: "code", message: "Enter the 6-digit code from your email." };

  const res = await api("/auth/v1/verify", {
    method: "POST",
    body: { type: "email", email: cleanEmail, token }
  });

  if (res.offline) return { ok: false, message: "No connection. Check your network and try again." };
  const raw = errorText(res.json);
  if (res.status === 429 || /rate limit|too many attempts/i.test(raw)) {
    return { ok: false, rateLimited: true, message: "Too many tries. Wait a minute, then try again." };
  }
  if (!res.ok) {
    if (badEmail(raw)) {
      return { ok: false, field: "email", message: "That email does not look right." };
    }
    // Supabase returns "Token has expired or is invalid" for a wrong, used or
    // old code. The local send time picks the clearer message for an old code.
    const old = sentAt && Date.now() - sentAt > CODE_EXPIRY_MS;
    if (old || (/expired/i.test(raw) && !/invalid|wrong/i.test(raw))) {
      return { ok: false, code: "expired", message: "That code has expired. Send a new code." };
    }
    return {
      ok: false,
      code: "wrong",
      message: "That code is wrong. Check the code and try again, or send a new code."
    };
  }

  const session = keepFrom(res.json || {}, "");
  if (!session.user_id) return { ok: false, message: "Something went wrong. Try again." };

  // A new account keeps the name from sign-up. If Supabase did not save it
  // with the code request, set it now before the app reads the profile.
  let finalName = session.name || "";
  const wanted = String(name || "").trim();
  if (!finalName && wanted.length >= 2) {
    if (await saveName(session.access_token, wanted)) {
      finalName = wanted;
      saveSession({ ...session, name: wanted });
    }
  }
  return { ok: true, name: finalName };
}

/* ---------- sessions that last, and work offline ---------- */

function decodeJwt(token) {
  try {
    const part = String(token).split(".")[1] || "";
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return {};
  }
}

// Takes a session that Supabase put in the URL after a link or code.
export function adoptSession({ access_token, refresh_token, expires_in, expires_at }) {
  if (!access_token) return null;
  const claims = decodeJwt(access_token);
  const session = {
    user_id: claims.sub || "",
    email: claims.email || "",
    name: (claims.user_metadata && claims.user_metadata.name) || "",
    access_token,
    refresh_token: refresh_token || "",
    expires_at: expires_at || claims.exp || Math.floor(Date.now() / 1000) + (Number(expires_in) || 3600)
  };
  if (!session.user_id) return null;
  saveSession(session);
  return session;
}

// Tell the server about a sign-out, but never wait for it: the device signs
// out even with no network. The request goes through the service worker so a
// 401 or 403 from an old revoked session is quiet in the page console. Both
// mean the session is already gone, and a 204 still ends the server session.
function remoteSignOut(token) {
  const path = "/auth/v1/logout";
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    api(path, { method: "POST", token }).catch(() => {});
    return;
  }
  navigator.serviceWorker.ready
    .then((reg) => {
      const worker = navigator.serviceWorker.controller || reg.active;
      if (!worker) return;
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {};
      worker.postMessage(
        { type: "bytelette:logout", url: `${SUPABASE.url}${path}`, token, apikey: SUPABASE.key },
        [channel.port2]
      );
    })
    .catch(() => {
      /* the device is already signed out */
    });
}

export function signOut() {
  const current = readSession();
  clearSession();
  clearLegacyResetKeys();
  if (current && current.access_token) remoteSignOut(current.access_token);
}

// Delete the signed-in account through the server function. The browser never
// holds a service key: the RPC removes the auth user and their progress rows.
export async function deleteOwnAccount() {
  const token = await getToken();
  if (!token) {
    return { ok: false, error: "Your session has ended. Sign in again, then try once more." };
  }
  const res = await api("/rest/v1/rpc/delete_own_account", {
    method: "POST",
    token,
    body: {},
    extra: { Accept: "application/json" }
  });
  if (res.ok) return { ok: true };
  if (res.offline) return { ok: false, offline: true, error: "No connection. Check your network and try again." };
  const detail = res.json ? JSON.stringify(res.json) : "";
  if (res.status === 404 || /could not find the function|schema cache|delete_own_account/i.test(detail)) {
    return { ok: false, missing: true, error: "Account deletion is not switched on yet. Nothing was deleted." };
  }
  if (res.status === 401) {
    return { ok: false, error: "Your session has ended. Sign in again, then try once more." };
  }
  return { ok: false, error: "Could not delete the account. Nothing was deleted. Try again." };
}

// One refresh at a time. Supabase rotates refresh tokens, so two parallel
// calls would invalidate each other and lose the sign-in.
let refreshPromise = null;

// Returns a usable session, or null when the refresh token is dead.
// With no network it returns the saved session: the app keeps working.
export async function refreshSession() {
  const current = readSession();
  if (!current) return null;
  const now = Math.floor(Date.now() / 1000);
  if (current.expires_at && current.expires_at - 60 > now) return current;
  if (!current.refresh_token) return current;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    let token = current.refresh_token;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await api("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: token }
      });

      if (res.offline) return readSession() || current;
      if (res.ok && res.json && res.json.access_token) {
        const latest = readSession() || current;
        const user = res.json.user || {};
        const next = {
          ...latest,
          user_id: user.id || latest.user_id,
          email: user.email || latest.email || "",
          name: (user.user_metadata && user.user_metadata.name) || latest.name || "",
          access_token: res.json.access_token,
          refresh_token: res.json.refresh_token || token,
          expires_at: res.json.expires_at || Math.floor(Date.now() / 1000) + (res.json.expires_in || 3600)
        };
        saveSession(next);
        return next;
      }

      if (res.status === 400 || res.status === 401) {
        // Another tab may have refreshed while this request was in flight.
        const latest = readSession();
        if (latest && latest.refresh_token && latest.refresh_token !== token) {
          token = latest.refresh_token;
          continue;
        }
        if (latest && latest.expires_at && latest.expires_at - 60 > Math.floor(Date.now() / 1000)) return latest;
        clearSession();
        return null;
      }
      // A server or network problem is not a sign-out.
      return readSession() || current;
    }
    return readSession() || current;
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

// Keep the saved session fresh while the app stays open, including an
// installed PWA window. It refreshes shortly before the access token expires.
let autoRefreshStarted = false;

export function startAutoRefresh() {
  if (autoRefreshStarted || typeof window === "undefined") return;
  autoRefreshStarted = true;
  const tick = () => {
    const current = readSession();
    if (!current || !current.refresh_token) return;
    const now = Math.floor(Date.now() / 1000);
    if (!current.expires_at || current.expires_at - now < 300) {
      refreshSession().catch(() => {});
    }
  };
  window.setInterval(tick, 30000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tick();
  });
  window.addEventListener("online", tick);
  tick();
}

// A token for one REST call. Refreshes first when it is close to the end.
export async function getToken() {
  const session = await refreshSession();
  return session ? session.access_token : "";
}

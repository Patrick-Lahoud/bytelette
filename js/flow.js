// The way in: choose account, sign in with an email and a 6-digit code,
// or make an account in a few short slides. There are no passwords in
// Bytelette: every way in uses a code sent to the email.
// Accounts are real (Supabase). js/auth.js holds the calls; js/sync.js holds
// the progress merge.

import {
  emailOk,
  requestEmailCode,
  verifyEmailCode,
  takeNextPage
} from "./auth.js?v=228";
import { EMAIL_CODE_MIN_LENGTH, EMAIL_CODE_MAX_LENGTH } from "./config.js?v=228";
import { bootSync, hasLocalProgress, savePlacement } from "./sync.js?v=228";
import { EXPERIENCE_OPTIONS } from "./placement.js?v=228";
import { brandMarkSvg } from "./brand.js?v=228";
import { trackEvent } from "./analytics.js?v=228";
import { burst } from "./motion.js?v=228";
import { playSound, primeSound } from "./sound.js?v=228";

const esc = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const SIGNIN_KEY = "bytelette.signin.v1";
const COOLDOWN_MS = 30 * 1000;

function readSignIn() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SIGNIN_KEY) || "null");
    if (!raw || typeof raw !== "object") return { email: "", sentAt: 0 };
    return {
      email: typeof raw.email === "string" ? raw.email : "",
      sentAt: Number(raw.sentAt) || 0
    };
  } catch {
    return { email: "", sentAt: 0 };
  }
}

function writeSignIn(next) {
  try {
    sessionStorage.setItem(SIGNIN_KEY, JSON.stringify(next));
  } catch {
    /* the current page still works; a reload asks for the email again */
  }
  return next;
}

function patchSignIn(patch) {
  return writeSignIn({ ...readSignIn(), ...patch });
}

function clearSignIn() {
  try {
    sessionStorage.removeItem(SIGNIN_KEY);
  } catch {
    /* nothing to clear */
  }
}

export function signInEmail() {
  return readSignIn().email || "";
}

const fieldOf = (input) => input.closest(".field");
const noteOf = (input) => fieldOf(input).querySelector(".field-note");

const SVG_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12.5l5 5L19.5 6.5"/></svg>';

const SVG_MAIL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4 7l8 6 8-6"/></svg>';

const BRAND = `<a class="brand" href="#/">
  <span class="brand-mark" aria-hidden="true">${brandMarkSvg("flow")}</span>
  <span class="brand-text">Bytelette</span>
</a>`;

function note(input, text, tone = "") {
  const holder = fieldOf(input);
  holder.classList.remove("is-bad", "is-good");
  if (tone) holder.classList.add(tone === "good" ? "is-good" : "is-bad");
  noteOf(input).textContent = text || "";
}

// Keep the field above the phone keyboard.
function keepVisible(input) {
  setTimeout(() => {
    input.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 320);
}

// One code box for every screen that asks for the 6-digit code.
function codeField(id) {
  return `<label class="field code-field" data-field="code">
    <span class="field-label">Code from the email</span>
    <input id="${id}" class="code-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="${EMAIL_CODE_MAX_LENGTH}" placeholder="········" spellcheck="false" enterkeyhint="go" aria-label="6-digit code from your email" />
    <span class="field-note">Numbers only. You can paste the whole code.</span>
  </label>`;
}

function codeLengthOk(value) {
  const length = String(value || "").length;
  return length >= EMAIL_CODE_MIN_LENGTH && length <= EMAIL_CODE_MAX_LENGTH;
}

// Fit the flow screens to the visible box while the phone keyboard is open.
// visualViewport gives the real visible height; 100dvh is the fallback.
(function watchFlowViewport() {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  if (!vv || typeof vv.addEventListener !== "function") return;
  const root = document.documentElement;
  let full = Math.round(vv.height || window.innerHeight || 0);
  let raf = 0;
  const phone = () => window.matchMedia("(max-width: 640px)").matches;
  const typing = () => {
    const el = document.activeElement;
    return !!(el && el.closest && el.closest(".flow") && /^(INPUT|TEXTAREA)$/.test(el.tagName));
  };
  function sync() {
    raf = 0;
    if (!phone() || !typing()) {
      full = Math.round(vv.height || window.innerHeight || 0);
      root.classList.remove("flow-kbd");
      document.body.classList.remove("flow-kbd");
      return;
    }
    const height = Math.round(vv.height || window.innerHeight || 0);
    const top = Math.max(0, Math.round(vv.offsetTop || 0));
    if (!full || height > full) full = height;
    const open = height < full - 90 || height <= 520;
    root.style.setProperty("--flow-vvh", `${height}px`);
    root.style.setProperty("--flow-vv-top", `${top}px`);
    root.classList.toggle("flow-kbd", open);
    document.body.classList.toggle("flow-kbd", open);
    if (open) {
      window.requestAnimationFrame(() => {
        const el = document.activeElement;
        const card = el && el.closest && el.closest(".flow-card");
        const submit = card && card.querySelector(".form-submit");
        if (submit) submit.scrollIntoView({ block: "nearest" });
      });
    }
  }
  const schedule = () => {
    if (raf) return;
    raf = window.requestAnimationFrame(sync);
  };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
})();

function shake(node) {
  if (!node) return;
  node.classList.remove("is-shake");
  void node.offsetWidth;
  node.classList.add("is-shake");
}

function flowTop(backHref, backText = "← Back") {
  let signedIn = false;
  try {
    signedIn = !!localStorage.getItem("bytelette.session.v1");
  } catch (err) {
    signedIn = false;
  }
  // The language switch stays on signed-out screens only. Signed-in users
  // change language from the Account tab.
  const langSwitch = signedIn
    ? ""
    : `<span class="lang-switch"><button type="button" data-lang-switch data-no-sound aria-label="Switch language to French (Canada)">Français</button></span>`;
  return `<div class="flow-top">
    ${BRAND}
    <div class="flow-top-actions">
      ${langSwitch}
      <a class="flow-back" href="${backHref}">${backText}</a>
    </div>
  </div>`;
}

function emailChip(email) {
  return `<div class="email-chip">
    <span class="email-chip-mark" aria-hidden="true">@</span>
    <span class="email-chip-text"><span>Email</span><b>${esc(email)}</b></span>
    <a class="email-chip-change" href="#/login">Change</a>
  </div>`;
}

function showError(el, text) {
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
}

/* ---------- account choice ---------- */

export function renderChoice(host) {
  host.innerHTML = `
    <div class="flow">
      ${flowTop("#/", "← Back")}
      <div class="flow-wrap">
        <div class="flow-card flow-card--wide">
          <div class="flow-head">
            <h1 class="flow-title">Let's get you learning.</h1>
            <p class="flow-sub">Two ways in. Pick the one that fits.</p>
          </div>
          ${
            hasLocalProgress()
              ? '<p class="flow-keep">Your progress on this device comes with you.</p>'
              : ""
          }
          <div class="choice-cards">
            <a class="choice-card" href="#/login">
              <span class="choice-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 8l-4 4 4 4"/><path d="M10 12h9"/><path d="M14 4H6a2 2 0 00-2 2v12a2 2 0 002 2h8"/></svg>
              </span>
              <span class="choice-text"><b>I have an account</b><span>Sign in with your email and a 6-digit code.</span></span>
              <span class="choice-go" aria-hidden="true">→</span>
            </a>
            <a class="choice-card" href="#/join">
              <span class="choice-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
              </span>
              <span class="choice-text"><b>I'm new here</b><span>Make an account in ${hasLocalProgress() ? "three" : "four"} short steps. No password.</span></span>
              <span class="choice-go" aria-hidden="true">→</span>
            </a>
          </div>
          <p class="flow-note">Free to use. No card, no install.</p>
        </div>
      </div>
    </div>`;

  return () => {};
}

/* ---------- sign in, step 1: email ---------- */

export function renderLoginEmail(host) {
  const draft = readSignIn();

  host.innerHTML = `
    <div class="flow">
      ${flowTop("#/start", "← Back")}
      <div class="flow-wrap">
        <form class="flow-card" id="login-email-form" novalidate>
          <div class="flow-head">
            <h1 class="flow-title">Welcome back.</h1>
            <p class="flow-sub">Type your email. We'll send you a 6-digit sign-in code. No password needed.</p>
          </div>

          <label class="field" data-field="email">
            <span class="field-label">Email</span>
            <input id="login-email" name="email" type="email" inputmode="email" autocomplete="email" spellcheck="false" enterkeyhint="send" value="${esc(draft.email)}" />
            <span class="field-note"></span>
          </label>

          <p class="form-error" id="login-error" role="alert" hidden></p>
          <button class="btn btn--primary btn--lg form-submit" id="login-continue" type="submit">Email me a code</button>
          <p class="flow-switch">New here? <a href="#/join">Make an account</a></p>
          <p class="flow-note">The code works once and expires on its own.</p>
        </form>
      </div>
    </div>`;

  const form = host.querySelector("#login-email-form");
  const email = host.querySelector("#login-email");
  const button = host.querySelector("#login-continue");
  const error = host.querySelector("#login-error");
  let busy = false;

  email.addEventListener("input", () => {
    showError(error, "");
    if (!email.value) note(email, "");
    else if (!emailOk(email.value)) note(email, "That email does not look right.", "bad");
    else note(email, "", "good");
  });

  email.addEventListener("focus", () => keepVisible(email));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!emailOk(email.value)) {
      note(email, "That email does not look right.", "bad");
      email.focus();
      playSound("wrong");
      shake(form);
      return;
    }
    const clean = email.value.trim().toLowerCase();
    const old = readSignIn();
    // A code was sent to this email a moment ago: go back to the code screen
    // instead of asking Supabase for a second email.
    if (old.email === clean && old.sentAt && Date.now() - old.sentAt < COOLDOWN_MS) {
      playSound("nav");
      location.hash = "#/login/code";
      return;
    }
    writeSignIn({ email: clean, sentAt: 0 });
    showError(error, "");
    primeSound();
    busy = true;
    button.disabled = true;
    button.textContent = "Sending…";

    const result = await requestEmailCode(clean);
    busy = false;
    button.disabled = false;
    button.textContent = "Email me a code";

    if (!result.ok) {
      if (result.field === "email") note(email, result.message, "bad");
      else showError(error, result.message || "We could not send a code right now. Try again in a moment.");
      playSound("wrong");
      shake(form);
      return;
    }

    patchSignIn({ email: clean, sentAt: Date.now() });
    playSound("nav");
    location.hash = "#/login/code";
  });

  return () => {};
}

/* ---------- sign in, step 2: the code from the email ---------- */

export function renderCodeLogin(host) {
  const draft = readSignIn();
  if (!emailOk(draft.email)) {
    location.hash = "#/login";
    return () => {};
  }
  if (!draft.sentAt) {
    location.hash = "#/login";
    return () => {};
  }

  const email = draft.email;
  let sentAt = draft.sentAt;
  let cooldownUntil = sentAt + COOLDOWN_MS;
  let timer = 0;
  let busy = false;

  const resendText = "Send a new code";
  const noticeText = `A code was sent to ${esc(email)}.`;
  const statusText = `A new code was sent to ${email}. The old code no longer works.`;

  host.innerHTML = `
    <div class="flow">
      ${flowTop("#/login", "← Change email")}
      <div class="flow-wrap">
        <div class="flow-card">
          <div class="flow-head">
            <h1 class="flow-title">Enter the code from the email.</h1>
            <p class="flow-sub">We sent a 6-digit code to <b>${esc(email)}</b>. Type it below to sign in.</p>
          </div>

          <p class="flow-notice" id="code-notice" role="status">${noticeText}</p>
          <p class="flow-status" id="code-status" role="status"></p>

          <form id="code-form" novalidate>
            ${codeField("signin-code")}
            <p class="form-error" id="code-error" role="alert" hidden></p>
            <button class="btn btn--primary btn--lg form-submit" id="code-submit" type="submit" disabled>Verify</button>
          </form>

          <div class="code-actions">
            <button class="btn btn--soft btn--block" id="resend-code" type="button"><span id="resend-label">${resendText}</span></button>
            <p class="flow-switch"><a href="#/login" id="try-another">Use a different email</a></p>
          </div>
        </div>
      </div>
    </div>`;

  const form = host.querySelector("#code-form");
  const input = host.querySelector("#signin-code");
  const submit = host.querySelector("#code-submit");
  const error = host.querySelector("#code-error");
  const notice = host.querySelector("#code-notice");
  const status = host.querySelector("#code-status");
  const resend = host.querySelector("#resend-code");
  const resendLabel = host.querySelector("#resend-label");

  function refreshSubmit() {
    submit.disabled = busy || !codeLengthOk(input.value);
  }

  function tick() {
    const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    if (remaining > 0) {
      resend.disabled = true;
      resendLabel.textContent = `${resendText} in ${remaining}s`;
    } else {
      resend.disabled = false;
      resendLabel.textContent = resendText;
    }
  }

  function startCooldown(ms = COOLDOWN_MS) {
    cooldownUntil = Date.now() + ms;
    window.clearInterval(timer);
    tick();
    timer = window.setInterval(tick, 250);
  }

  input.addEventListener("input", () => {
    const clean = input.value.replace(/\D/g, "").slice(0, EMAIL_CODE_MAX_LENGTH);
    if (clean !== input.value) input.value = clean;
    fieldOf(input).classList.remove("is-bad");
    showError(error, "");
    refreshSubmit();
  });

  // The Verify button waits for the minimum code length. Enter with fewer
  // digits (or none) shows the normal note instead of doing nothing.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || busy || codeLengthOk(input.value)) return;
    event.preventDefault();
    note(input, "Enter the 6-digit code from your email.", "bad");
  });

  input.addEventListener("focus", () => {
    keepVisible(input);
    // With the keyboard open, keep the Verify button in view below the boxes.
    setTimeout(() => {
      if (host.isConnected) submit.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 520);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    primeSound();
    if (!codeLengthOk(input.value)) {
      playSound("wrong");
      note(input, "Enter the 6-digit code from your email.", "bad");
      input.focus();
      return;
    }

    busy = true;
    refreshSubmit();
    submit.textContent = "Checking…";
    showError(error, "");
    note(input, "", "");

    const result = await verifyEmailCode({ email, code: input.value, sentAt });
    busy = false;
    if (result.ok) {
      submit.textContent = "You're in";
      playSound("signin");
      clearSignIn();
      await bootSync();
      setTimeout(() => {
        location.hash = takeNextPage() || "#/path";
      }, 260);
      return;
    }

    submit.textContent = "Verify";
    refreshSubmit();
    showError(error, result.message);
    note(input, "", "");
    if (result.code === "wrong" || result.code === "expired") {
      fieldOf(input).classList.add("is-bad");
    }
    if (result.rateLimited) startCooldown(COOLDOWN_MS);
    playSound("wrong");
    shake(form);
    input.focus();
    input.select();
  });

  resend.addEventListener("click", async () => {
    if (resend.disabled || busy) return;
    primeSound();
    resend.disabled = true;
    resendLabel.textContent = "Sending…";
    showError(error, "");
    status.textContent = "";

    const result = await requestEmailCode(email);
    if (result.ok) {
      sentAt = Date.now();
      patchSignIn({ email, sentAt });
      input.value = "";
      fieldOf(input).classList.remove("is-bad");
      refreshSubmit();
      notice.innerHTML = noticeText;
      status.textContent = statusText;
      startCooldown(COOLDOWN_MS);
      input.focus();
      return;
    }

    tick();
    showError(error, result.message || "We could not send a code right now. Try again in a moment.");
    playSound("wrong");
    shake(form);
    if (result.rateLimited) startCooldown(COOLDOWN_MS);
  });

  window.clearInterval(timer);
  tick();
  if (cooldownUntil > Date.now()) {
    timer = window.setInterval(tick, 250);
  }
  setTimeout(() => {
    if (host.isConnected && !input.value) input.focus();
  }, 220);

  return () => {
    window.clearInterval(timer);
  };
}

/* ---------- create account, one slide at a time ---------- */

export function renderJoin(host) {
  const hasProgress = hasLocalProgress();
  const STEPS = hasProgress
    ? { name: 0, email: 1, code: 2, done: 3, total: 3 }
    : { name: 0, experience: 1, email: 2, code: 3, done: 4, total: 4 };
  const draft = { name: "", email: "", experience: null, step: 0, sentEmail: "", sentAt: 0 };
  let timer = 0;
  let cooldownUntil = 0;
  let busy = false;

  host.innerHTML = `
    <div class="flow">
      ${flowTop("#/start", "← Back")}
      <div class="flow-wrap"><div id="join-stage"></div></div>
    </div>`;

  const stage = host.querySelector("#join-stage");

  function steps(index) {
    return `<div class="join-steps" aria-hidden="true">${Array.from(
      { length: STEPS.total },
      (_, i) => `<i class="${i < index ? "done" : i === index ? "on" : ""}"></i>`
    ).join("")}</div>`;
  }

  function tick() {
    const resend = stage.querySelector("#join-resend");
    const resendLabel = stage.querySelector("#join-resend-label");
    if (!resend || !resendLabel) return;
    const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    if (remaining > 0) {
      resend.disabled = true;
      resendLabel.textContent = `Send a new code in ${remaining}s`;
    } else {
      resend.disabled = false;
      resendLabel.textContent = "Send a new code";
    }
  }

  function startCooldown(ms = COOLDOWN_MS) {
    cooldownUntil = Date.now() + ms;
    window.clearInterval(timer);
    tick();
    timer = window.setInterval(tick, 250);
  }

  function go(next, dir = "fwd") {
    window.clearTimeout(timer);
    window.clearInterval(timer);
    if (next < 0) {
      location.hash = "#/start";
      return;
    }
    const previousStep = draft.step;
    draft.step = next;
    if (previousStep !== next) playSound("nav");
    render(dir);
  }

  function render(dir) {
    window.clearInterval(timer);
    if (draft.step === STEPS.done) {
      stage.innerHTML = `<div class="join-done-screen">${body()}</div>`;
      wire();
      const placement = !hasProgress && draft.experience && draft.experience !== "skip";
      burst(window.innerWidth / 2, Math.max(150, window.innerHeight * 0.3), 96);
      timer = window.setTimeout(() => {
        location.hash = placement ? "#/placement/run" : takeNextPage() || "#/path";
      }, 1600);
      return;
    }

    stage.innerHTML = `
      <div class="join-card ${dir === "back" ? "slide-back" : ""}">
        <div class="join-head">
          ${steps(draft.step)}
          <span class="step-count">Step ${draft.step + 1} of ${STEPS.total}</span>
        </div>
        <div class="join-panel">
          <div class="join-body">${body()}</div>
          ${draft.step < STEPS.done ? nav() : ""}
          <p class="join-legal">By creating an account you agree to the <a href="terms.html" target="_blank" rel="noopener">Terms</a> and the <a href="privacy.html" target="_blank" rel="noopener">Privacy notice</a>.</p>
        </div>
      </div>`;

    wire();

    if (draft.step === STEPS.email && draft.emailError) {
      const input = stage.querySelector("#join-email");
      if (input) note(input, draft.emailError, "bad");
    }
    if (draft.step === STEPS.code) {
      tick();
      if (cooldownUntil > Date.now()) timer = window.setInterval(tick, 250);
    }
  }

  function body() {
    if (draft.step === STEPS.name) {
      return `
        <form class="slide-form" novalidate>
          <div class="flow-head">
            <h1 class="flow-title">What should we call you?</h1>
            <p class="flow-sub">A first name is enough.</p>
          </div>
          <label class="field" data-field="name">
            <span class="field-label">Your name</span>
            <input id="join-name" name="name" type="text" autocomplete="given-name" enterkeyhint="next" value="${esc(draft.name)}" />
            <span class="field-note"></span>
          </label>
        </form>`;
    }
    if (!hasProgress && draft.step === STEPS.experience) {
      return `
        <div class="flow-head">
          <h1 class="flow-title">How much Python do you know?</h1>
          <p class="flow-sub">Pick the closest one. We'll find your spot with a few short tasks.</p>
        </div>
        <div class="choice-cards">
          ${EXPERIENCE_OPTIONS.map(
            (opt) => `
            <button class="choice-card experience-card" type="button" data-experience="${opt.id}">
              <span class="choice-text"><b>${esc(opt.label)}</b><span>${esc(opt.note)}</span></span>
              <span class="choice-go" aria-hidden="true">→</span>
            </button>`
          ).join("")}
        </div>
        <button class="link experience-skip" type="button" data-skip-experience>Skip, start at the beginning</button>`;
    }
    if (draft.step === STEPS.email) {
      return `
        <form class="slide-form" novalidate>
          <div class="flow-head">
            <h1 class="flow-title">Where should we save your progress?</h1>
            <p class="flow-sub">Use an email you check. We'll send you a 6-digit code to confirm it. No password needed.</p>
          </div>
          <label class="field" data-field="email">
            <span class="field-label">Email</span>
            <input id="join-email" name="email" type="email" inputmode="email" autocomplete="email" spellcheck="false" enterkeyhint="send" value="${esc(draft.email)}" />
            <span class="field-note"></span>
          </label>
          <p class="form-error" id="join-email-error" role="alert" hidden></p>
        </form>`;
    }
    if (draft.step === STEPS.code) {
      return `
        <form class="slide-form" id="join-code-form" novalidate>
          <div class="flow-head">
            <h1 class="flow-title">Enter the code from the email.</h1>
            <p class="flow-sub">We sent a 6-digit code to <b>${esc(draft.email)}</b>. Type it below to finish.</p>
          </div>
          <p class="flow-notice">A code was sent to ${esc(draft.email)}.</p>
          <p class="flow-status" id="join-code-status" role="status"></p>
          ${codeField("join-code")}
          <p class="form-error" id="join-code-error" role="alert" hidden></p>
        </form>
        <div class="code-actions">
          <button class="btn btn--soft btn--block" id="join-resend" type="button"><span id="join-resend-label">Send a new code</span></button>
          <p class="flow-switch"><button class="link" type="button" id="join-change-email">Use a different email</button></p>
        </div>`;
    }
    const placement = !hasProgress && draft.experience && draft.experience !== "skip";
    return `
      <div class="join-done">
        <div class="done-badge" aria-hidden="true">${SVG_CHECK}</div>
        <p class="done-kicker">Account ready</p>
        <h1 class="flow-title">You're in, ${esc(draft.name.split(" ")[0] || "friend")}.</h1>
        <p class="flow-sub">${placement ? "Let's find your spot." : "Lesson one is waiting."}</p>
        <a class="btn btn--primary btn--lg" href="${placement ? "#/placement/run" : "#/path"}">${placement ? "Start placement" : "Start learning"}</a>
      </div>`;
  }

  function nextLabel() {
    if (draft.step === STEPS.email) return "Send code";
    if (draft.step === STEPS.code) return "Verify";
    return "Next";
  }

  function nav() {
    const choose = !hasProgress && draft.step === STEPS.experience;
    return `
      <div class="join-nav">
        <button class="join-back" type="button" data-back ${draft.step === 0 ? "hidden" : ""}>Back</button>
        ${
          choose
            ? ""
            : `<button class="btn btn--primary join-next" type="button" data-next>${nextLabel()}</button>`
        }
      </div>`;
  }

  function refreshNext() {
    const button = stage.querySelector(".join-next");
    if (!button) return;
    if (busy) {
      button.disabled = true;
      return;
    }
    if (draft.step === STEPS.code) {
      const input = stage.querySelector("#join-code");
      button.disabled = !(input && codeLengthOk(input.value));
    } else {
      button.disabled = false;
    }
  }

  function wire() {
    const nameInput = stage.querySelector("#join-name");
    const emailInput = stage.querySelector("#join-email");
    const codeInput = stage.querySelector("#join-code");
    const form = stage.querySelector(".slide-form");

    stage.querySelectorAll("[data-next]").forEach((button) => {
      button.addEventListener("click", () => advance());
    });
    const backBtn = stage.querySelector("[data-back]");
    if (backBtn) {
      backBtn.addEventListener("click", () => go(draft.step - 1, "back"));
    }

    stage.querySelectorAll("[data-experience]").forEach((button) => {
      button.addEventListener("click", () => {
        draft.experience = button.dataset.experience;
        advance();
      });
    });
    const skipBtn = stage.querySelector("[data-skip-experience]");
    if (skipBtn) {
      skipBtn.addEventListener("click", () => {
        draft.experience = "skip";
        advance();
      });
    }

    if (nameInput) {
      nameInput.addEventListener("focus", () => keepVisible(nameInput));
      nameInput.addEventListener("input", () => {
        draft.name = nameInput.value;
        const good = draft.name.trim().length >= 2;
        if (!draft.name.trim()) note(nameInput, "");
        else if (!good) note(nameInput, "Two letters or more, please.", "bad");
        else note(nameInput, "", "good");
      });
    }

    if (emailInput) {
      emailInput.addEventListener("focus", () => keepVisible(emailInput));
      emailInput.addEventListener("input", () => {
        draft.email = emailInput.value;
        draft.emailError = "";
        showError(stage.querySelector("#join-email-error"), "");
        if (!draft.email) note(emailInput, "");
        else if (!emailOk(draft.email)) note(emailInput, "That email does not look right.", "bad");
        else note(emailInput, "", "good");
      });
    }

    if (codeInput) {
      const error = stage.querySelector("#join-code-error");
      codeInput.addEventListener("focus", () => {
        keepVisible(codeInput);
        setTimeout(() => {
          const submit = stage.querySelector(".join-next");
          if (submit && stage.isConnected) submit.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }, 520);
      });
      codeInput.addEventListener("input", () => {
        const clean = codeInput.value.replace(/\D/g, "").slice(0, EMAIL_CODE_MAX_LENGTH);
        if (clean !== codeInput.value) codeInput.value = clean;
        fieldOf(codeInput).classList.remove("is-bad");
        showError(error, "");
        refreshNext();
      });
      codeInput.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || busy || codeLengthOk(codeInput.value)) return;
        event.preventDefault();
        note(codeInput, "Enter the 6-digit code from your email.", "bad");
      });
      refreshNext();

      const resend = stage.querySelector("#join-resend");
      const resendLabel = stage.querySelector("#join-resend-label");
      const status = stage.querySelector("#join-code-status");
      if (resend) {
        resend.addEventListener("click", async () => {
          if (resend.disabled || busy) return;
          primeSound();
          resend.disabled = true;
          resendLabel.textContent = "Sending…";
          showError(error, "");
          status.textContent = "";
          const result = await requestEmailCode(draft.email, { name: draft.name });
          if (result.ok) {
            draft.sentEmail = draft.email;
            draft.sentAt = Date.now();
            codeInput.value = "";
            fieldOf(codeInput).classList.remove("is-bad");
            readyNext();
            refreshNext();
            status.textContent = `A new code was sent to ${draft.email}. The old code no longer works.`;
            startCooldown(COOLDOWN_MS);
            codeInput.focus();
            return;
          }
          tick();
          showError(error, result.message || "We could not send a code right now. Try again in a moment.");
          playSound("wrong");
          shake(stage.querySelector(".join-card"));
          if (result.rateLimited) startCooldown(COOLDOWN_MS);
        });
      }
      const change = stage.querySelector("#join-change-email");
      if (change) {
        change.addEventListener("click", () => go(STEPS.email, "back"));
      }
    }

    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        advance();
      });
    }

    const focus = nameInput || emailInput || codeInput;
    if (focus && draft.step > 0 && draft.step < STEPS.done) {
      setTimeout(() => focus.focus(), 260);
    }
  }

  function readyNext() {
    const error = stage.querySelector("#join-code-error");
    showError(error, "");
    // Re-score the Next button on the current step.
    refreshNext();
  }

  async function advance() {
    if (busy) return;
    if (draft.step === STEPS.name) {
      const input = stage.querySelector("#join-name");
      if (draft.name.trim().length < 2) {
        note(input, "Two letters or more, please.", "bad");
        input.focus();
        playSound("wrong");
        return;
      }
      go(hasProgress ? STEPS.email : STEPS.experience);
      return;
    }
    if (!hasProgress && draft.step === STEPS.experience) {
      if (!draft.experience) return;
      go(STEPS.email);
      return;
    }
    if (draft.step === STEPS.email) {
      const input = stage.querySelector("#join-email");
      const error = stage.querySelector("#join-email-error");
      const clean = String(draft.email || "").trim().toLowerCase();
      if (!emailOk(clean)) {
        note(input, "That email does not look right.", "bad");
        input.focus();
        playSound("wrong");
        shake(stage.querySelector(".join-card"));
        return;
      }
      draft.email = clean;
      // A code was sent to this email a moment ago: go back to the code slide
      // instead of asking Supabase for a second email.
      if (draft.sentEmail === clean && draft.sentAt && Date.now() - draft.sentAt < COOLDOWN_MS) {
        go(STEPS.code);
        return;
      }
      const button = stage.querySelector(".join-next");
      busy = true;
      if (button) {
        button.disabled = true;
        button.textContent = "Sending…";
      }
      showError(error, "");
      primeSound();
      const result = await requestEmailCode(clean, { name: draft.name });
      busy = false;
      if (!result.ok) {
        if (button) {
          button.disabled = false;
          button.textContent = "Send code";
        }
        if (result.field === "email") note(input, result.message, "bad");
        else showError(error, result.message || "We could not send a code right now. Try again in a moment.");
        playSound("wrong");
        shake(stage.querySelector(".join-card"));
        return;
      }
      draft.sentEmail = clean;
      draft.sentAt = Date.now();
      cooldownUntil = draft.sentAt + COOLDOWN_MS;
      playSound("nav");
      draft.step = STEPS.code;
      render("fwd");
      return;
    }
    if (draft.step === STEPS.code) {
      const form = stage.querySelector("#join-code-form");
      const input = stage.querySelector("#join-code");
      const error = stage.querySelector("#join-code-error");
      const button = stage.querySelector(".join-next");
      if (!codeLengthOk(input.value)) {
        note(input, "Enter the 6-digit code from your email.", "bad");
        input.focus();
        playSound("wrong");
        return;
      }
      busy = true;
      refreshNext();
      if (button) button.textContent = "Checking…";
      showError(error, "");
      note(input, "", "");
      primeSound();
      const result = await verifyEmailCode({
        email: draft.email,
        code: input.value,
        sentAt: draft.sentAt,
        name: draft.name
      });
      busy = false;
      if (!result.ok) {
        if (button) button.textContent = "Verify";
        refreshNext();
        showError(error, result.message || "That code did not work. Send a new code and try again.");
        if (result.code === "wrong" || result.code === "expired") fieldOf(input).classList.add("is-bad");
        if (result.rateLimited) startCooldown(COOLDOWN_MS);
        playSound("wrong");
        shake(form);
        input.focus();
        input.select();
        return;
      }
      draft.name = result.name || draft.name;
      trackEvent("signup_complete");
      playSound("signin");
      // Keep the progress already on this device with the new account.
      await bootSync();
      if (!hasProgress) {
        const chosen = draft.experience && draft.experience !== "skip";
        savePlacement({
          experience: chosen ? draft.experience : "skip",
          placed: 1,
          updatedAt: Date.now(),
          done: !chosen
        });
      }
      go(STEPS.done);
      return;
    }
  }

  render();
  return () => {
    window.clearTimeout(timer);
    window.clearInterval(timer);
  };
}

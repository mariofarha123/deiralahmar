const { randomBytes, scrypt } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const SITE_URL = "https://www.deiralahmar.com";
const REGISTRATION_URL = "https://script.google.com/macros/s/AKfycbxF8nNoZauOWtnooj1dGDxrmJ5WO4-sX4SWfxARQKkN8IOptAWBLlp60cVPfCHF3in9/exec";
const LOGIN_COOKIE = "__Host-draw-login";
const SESSION_COOKIE = "__Host-draw-session";
const TOKEN = /^[a-f0-9]{64}$/;
const USERNAME = /^[a-z0-9._-]{3,40}$/;
const MIN_PASSWORD_LENGTH = 5;
const scryptAsync = promisify(scrypt);

function cookie(name, value, maxAge) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function readCookie(req, name) {
  const field = (req.headers.cookie ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  const value = field?.slice(name.length + 1) ?? "";
  return TOKEN.test(value) ? value : "";
}

async function requestRegistration(adminAction, params = {}) {
  const response = await fetch(REGISTRATION_URL, {
    method: "POST",
    body: new URLSearchParams({ adminAction, ...params }),
    signal: AbortSignal.timeout(18000),
  });
  if (!response.ok) throw new Error("The registration service is unavailable.");
  return response.json();
}

function redirect(res, location) {
  res.statusCode = 303;
  res.setHeader("Location", location);
  res.end();
}

function html(res, page, status = 200) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Keep the Origin header on form submissions within this origin.
  res.setHeader("Referrer-Policy", "same-origin");
  res.end(page);
}

function authPage(res, { heading, content, error = "", status = 200 }) {
  html(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Christmas Draw | ${heading}</title><style>
    *{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:1rem;background:linear-gradient(#0005,#000d),url('/assets/background-poster.jpg') center/cover #101a14;color:#fffaf0;font:1rem system-ui,sans-serif}main{width:min(100%,26rem);text-align:center;background:#14241bf2;border:1px solid #fff4;border-radius:28px;padding:clamp(1rem,5vw,2rem)}img{width:5rem;height:auto}h1{margin:.55rem 0;font-size:1.65rem}p{margin:.55rem 0;line-height:1.45;color:#fffaf0cf}form{display:grid;gap:.65rem;margin-top:1rem;text-align:left}label{display:grid;gap:.25rem;font-weight:600}input{width:100%;min-height:2.7rem;border:1px solid #fff5;border-radius:12px;padding:.45rem .65rem;background:#0a1710;color:#fff;font:inherit}a{color:#f2c96b}.button{display:block;width:100%;margin-top:.35rem;padding:.75rem;border:0;border-radius:14px;background:#d62b2b;color:#fff;text-align:center;text-decoration:none;font:inherit;font-weight:700;cursor:pointer}a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #f2c96b;outline-offset:3px}.error{color:#ffc1b5}.secondary{margin-top:1rem;font-size:.94rem}</style></head><body><main><img src="/assets/logo.png" alt="بالضيعة أحلى" lang="ar"><h1>${heading}</h1>${error ? `<p class="error" role="alert">${error}</p>` : ""}${content}</main></body></html>`, status);
}

function googleSignIn(res) {
  const state = randomBytes(32).toString("hex");
  const login = new URL(REGISTRATION_URL);
  login.searchParams.set("adminState", state);
  const accountChooser = new URL("https://accounts.google.com/AccountChooser");
  accountChooser.searchParams.set("continue", login.href);
  res.setHeader("Set-Cookie", [cookie(LOGIN_COOKIE, state, 600), cookie(SESSION_COOKIE, "", 0)]);
  return accountChooser.href;
}

function signIn(res, configured, error = "", status = 200) {
  const google = googleSignIn(res);
  const content = configured
    ? `<form action="/admin/login" method="post"><label>Username<input name="username" autocomplete="username" autocapitalize="none" maxlength="40" required></label><label>Password<input name="password" type="password" autocomplete="current-password" maxlength="256" required></label><button class="button" type="submit">Sign in</button></form><p class="secondary"><a href="${google}">Recover access with Google</a></p>`
    : `<p>Use the Google account that owns the registration sheet to set up your admin login.</p><a class="button" href="${google}">Continue with Google</a>`;
  authPage(res, { heading: "Organizer sign-in", content, error, status });
}

async function showSignIn(res, error = "") {
  const result = await requestRegistration("passwordInfo");
  if (!result.ok) throw new Error("The organizer sign-in is unavailable.");
  return signIn(res, TOKEN.test(result.salt), error);
}

function passwordSetup(res, error = "", status = 200) {
  authPage(res, {
    heading: "Set admin password",
    content: `<p>Choose a username and a password of at least ${MIN_PASSWORD_LENGTH} characters for Christmas Draw.</p><form action="/admin/password" method="post"><label>Username<input name="username" autocomplete="username" autocapitalize="none" minlength="3" maxlength="40" pattern="[A-Za-z0-9._\\-]{3,40}" required></label><label>Password<input name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" maxlength="256" required></label><label>Confirm password<input name="confirm" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" maxlength="256" required></label><button class="button" type="submit">Save and sign in</button></form><p class="secondary"><a href="/admin">Back to the draw</a></p>`,
    error, status,
  });
}

function readCredentials(body) {
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  return USERNAME.test(username) && password.length >= MIN_PASSWORD_LENGTH && password.length <= 256 ? { username, password } : null;
}

async function passwordProof(credentials, salt) {
  const value = await scryptAsync(`${credentials.username}\0${credentials.password}`, Buffer.from(salt, "hex"), 32, {
    N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024,
  });
  return value.toString("hex");
}

async function saveOrganizerPassword(session, credentials) {
  const salt = randomBytes(32).toString("hex");
  const proof = await passwordProof(credentials, salt);
  const result = await requestRegistration("passwordSet", { session, salt, proof }).catch(() => null);
  if (result?.ok) return true;

  // The script can store the password before the request loses its response.
  const current = await requestRegistration("passwordInfo").catch(() => null);
  return current?.ok && (current.salt === salt || (result?.code === "UNAUTHORIZED" && TOKEN.test(current.salt)));
}

function returnToSignIn(res) {
  res.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
  return redirect(res, "/admin");
}

function startSession(res, result) {
  res.setHeader("Set-Cookie", [cookie(LOGIN_COOKIE, "", 0), cookie(SESSION_COOKIE, result.session, result.maxAge)]);
  return redirect(res, "/admin");
}

function json(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

module.exports = async function admin(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const { pathname, searchParams: params } = new URL(req.url, SITE_URL);
  const action = params.get("operation") ?? {
    "/admin/session": "session",
    "/admin/state": "state",
    "/admin/draw": "draw",
    "/admin/practice": "practice",
    "/admin/login": "login",
    "/admin/logout": "logout",
    "/admin/password": "password",
    "/admin/recover": "recover",
  }[pathname] ?? (pathname.startsWith("/server/") ? "unavailable" : "page");
  if (!["page", "session", "state", "draw", "practice", "login", "logout", "password", "recover"].includes(action)) return json(res, 404, { error: "Page not found." });
  const methods = action === "password" ? ["GET", "POST"] : ["draw", "practice", "login", "logout"].includes(action) ? ["POST"] : ["GET"];
  if (!methods.includes(req.method)) {
    res.setHeader("Allow", methods.join(", "));
    return json(res, 405, { error: "Method not allowed." });
  }
  if (action === "page" && req.headers.host === "deiralahmar.vercel.app") {
    return redirect(res, `${SITE_URL}/admin`);
  }
  if (req.method === "POST" && req.headers.origin !== SITE_URL) return json(res, 403, { error: "Forbidden." });

  try {
    if (action === "recover") return redirect(res, googleSignIn(res));
    if (action === "session") {
      const state = params.get("state");
      const code = params.get("code");
      if (!TOKEN.test(state) || !TOKEN.test(code) || state !== readCookie(req, LOGIN_COOKIE)) return redirect(res, "/admin?expired=1");
      const result = await requestRegistration("exchange", { state, code });
      if (!result.ok || !TOKEN.test(result.session)) return redirect(res, "/admin?expired=1");
      return startSession(res, result);
    }

    const session = readCookie(req, SESSION_COOKIE);
    if (action === "login") {
      const info = await requestRegistration("passwordInfo");
      if (!info.ok) throw new Error("The organizer sign-in is unavailable.");
      if (!TOKEN.test(info.salt)) return signIn(res, false);
      const credentials = readCredentials(req.body);
      const invalid = "The username or password is incorrect.";
      const limited = "Too many attempts. Try again in 15 minutes or recover access with Google.";
      if (info.limited) return signIn(res, true, limited, 429);
      if (!credentials) return signIn(res, true, invalid, 401);
      const result = await requestRegistration("login", { salt: info.salt, proof: await passwordProof(credentials, info.salt) });
      if (result.ok && TOKEN.test(result.session)) return startSession(res, result);
      if (result.code === "RATE_LIMITED") return signIn(res, true, limited, 429);
      if (result.code !== "UNAUTHORIZED") throw new Error("The organizer sign-in is unavailable.");
      return signIn(res, true, invalid, 401);
    }
    if (action === "logout") {
      res.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
      if (session) await requestRegistration("logout", { session });
      return redirect(res, "/admin");
    }
    if (!session && action === "page") return await showSignIn(res, params.has("expired") ? "Your sign-in link expired. Please sign in again." : "");
    if (!session && action === "password") return redirect(res, "/admin");
    if (!session) return json(res, 401, { error: "Organizer sign-in required." });

    if (action === "password") {
      const permission = await requestRegistration("passwordSetup", { session });
      if (req.method === "POST" && permission.code === "UNAUTHORIZED") return returnToSignIn(res);
      if (!permission.ok) return authPage(res, { heading: "Set admin password", content: '<p>Use the organizer’s Google account to manage the password.</p><p><a href="/admin/recover">Recover access with Google</a></p>', status: 403 });
      if (req.method === "GET") return passwordSetup(res);
      const credentials = readCredentials(req.body);
      if (!credentials) return passwordSetup(res, `Use a 3–40 character username and a password of at least ${MIN_PASSWORD_LENGTH} characters.`, 400);
      if (credentials.password !== req.body.confirm) return passwordSetup(res, "The passwords don’t match.", 400);
      if (await saveOrganizerPassword(session, credentials)) return returnToSignIn(res);
      return passwordSetup(res, "We couldn’t confirm the password was saved. Try signing in, or try setup again.", 502);
    }

    const result = await requestRegistration(action === "page" ? "state" : action, { session });
    if (!result.ok) {
      if (result.code !== "UNAUTHORIZED") throw new Error("The registration service rejected the request.");
      if (action === "page") return await showSignIn(res, "Your session expired. Please sign in again.");
      return json(res, 401, { error: "Organizer sign-in required." });
    }
    if (action !== "page") return json(res, 200, result.state);

    const page = await readFile(path.join(process.cwd(), "server", "admin.html"), "utf8");
    const state = JSON.stringify(result.state).replace(/</g, "\\u003c");
    const organizerLink = result.googleOrganizer ? '<a href="/admin/password">Set password</a>' : "Organizer access";
    return html(res, page.replace("<!-- organizer-access -->", organizerLink)
      .replace("<!-- draw-state -->", `<script type="application/json" id="draw-state">${state}</script>`));
  } catch {
    console.error("Organizer request failed.", action);
    return json(res, 502, { error: "The registration service is temporarily unavailable." });
  }
};

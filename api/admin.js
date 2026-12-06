const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");

const SITE_URL = "https://www.deiralahmar.com";
const REGISTRATION_URL = "https://script.google.com/macros/s/AKfycbxF8nNoZauOWtnooj1dGDxrmJ5WO4-sX4SWfxARQKkN8IOptAWBLlp60cVPfCHF3in9/exec";
const LOGIN_COOKIE = "__Host-draw-login";
const SESSION_COOKIE = "__Host-draw-session";
const TOKEN = /^[a-f0-9]{64}$/;

function cookie(name, value, maxAge) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function readCookie(req, name) {
  const field = (req.headers.cookie ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  const value = field?.slice(name.length + 1) ?? "";
  return TOKEN.test(value) ? value : "";
}

async function requestRegistration(adminAction, params) {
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
  res.end(page);
}

function signIn(res, expired) {
  const state = randomBytes(32).toString("hex");
  const login = new URL(REGISTRATION_URL);
  login.searchParams.set("adminState", state);
  const accountChooser = new URL("https://accounts.google.com/AccountChooser");
  accountChooser.searchParams.set("continue", login.href);
  res.setHeader("Set-Cookie", [cookie(LOGIN_COOKIE, state, 600), cookie(SESSION_COOKIE, "", 0)]);
  html(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Christmas Draw | Organizer sign-in</title><style>
    *{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:1rem;background:linear-gradient(#0005,#000d),url('/assets/background-poster.jpg') center/cover #101a14;color:#fffaf0;font:1rem system-ui,sans-serif}main{width:min(100%,26rem);text-align:center;background:#14241bf2;border:1px solid #fff4;border-radius:28px;padding:clamp(1.5rem,6vw,2.5rem)}img{width:6rem;height:auto}h1{margin:.7rem 0;font-size:1.75rem}p{line-height:1.5;color:#fffaf0cf}a{display:block;margin-top:1.25rem;padding:.85rem;border-radius:14px;background:#d62b2b;color:#fff;text-decoration:none;font-weight:700}a:focus-visible{outline:2px solid #fff;outline-offset:4px}</style></head><body><main><img src="/assets/logo.png" alt="بالضيعة أحلى" lang="ar"><h1>Christmas Draw</h1><p>${expired ? "Your sign-in link expired. Please sign in again." : "Sign in with the Google account that owns the registration spreadsheet."}</p><a href="${accountChooser.href}">Continue with Google</a></main></body></html>`);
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

  const { pathname, searchParams: params } = new URL(req.url, SITE_URL);
  const action = params.get("operation") ?? {
    "/admin/session": "session",
    "/admin/state": "state",
    "/admin/draw": "draw",
  }[pathname] ?? (pathname.startsWith("/server/") ? "unavailable" : "page");
  if (!["page", "session", "state", "draw"].includes(action)) return json(res, 404, { error: "Page not found." });
  const method = action === "draw" ? "POST" : "GET";
  if (req.method !== method) {
    res.setHeader("Allow", method);
    return json(res, 405, { error: "Method not allowed." });
  }
  if (action === "page" && req.headers.host === "deiralahmar.vercel.app") {
    return redirect(res, `${SITE_URL}/admin`);
  }
  if (action === "draw" && req.headers.origin !== SITE_URL) return json(res, 403, { error: "Forbidden." });

  try {
    if (action === "session") {
      const state = params.get("state");
      const code = params.get("code");
      if (!TOKEN.test(state) || !TOKEN.test(code) || state !== readCookie(req, LOGIN_COOKIE)) return redirect(res, "/admin?expired=1");
      const result = await requestRegistration("exchange", { state, code });
      if (!result.ok || !TOKEN.test(result.session)) return redirect(res, "/admin?expired=1");
      res.setHeader("Set-Cookie", [cookie(LOGIN_COOKIE, "", 0), cookie(SESSION_COOKIE, result.session, result.maxAge)]);
      return redirect(res, "/admin");
    }

    const session = readCookie(req, SESSION_COOKIE);
    if (!session && action === "page") return signIn(res, params.has("expired"));
    if (!session) return json(res, 401, { error: "Organizer sign-in required." });

    const result = await requestRegistration(action === "draw" ? "draw" : "state", { session });
    if (!result.ok) {
      if (result.code !== "UNAUTHORIZED") throw new Error("The registration service rejected the request.");
      if (action === "page") return signIn(res, true);
      return json(res, 401, { error: "Organizer sign-in required." });
    }
    if (action !== "page") return json(res, 200, result.state);

    const page = await readFile(path.join(process.cwd(), "server", "admin.html"), "utf8");
    const state = JSON.stringify(result.state).replace(/</g, "\\u003c");
    return html(res, page.replace("<!-- draw-state -->", `<script type="application/json" id="draw-state">${state}</script>`));
  } catch (error) {
    console.error(error.message);
    return json(res, 502, { error: "The registration service is temporarily unavailable." });
  }
};

const LEGACY_DRAW_RESULT_PROPERTY = "CHRISTMAS_DRAW_RESULT";
const DRAW_HISTORY_SHEET_NAME = "Draw History";
const DRAW_HISTORY_HEADERS = ["Winner Code", "Eligible Code Count", "Drawn At"];
const DRAW_PASSWORD_PROPERTY = "CHRISTMAS_DRAW_PASSWORD";
const DRAW_LOGIN_LIMIT_PROPERTY = "CHRISTMAS_DRAW_LOGIN_LIMIT";
const DRAW_CODE_PATTERN = /^DA-(?:[1-9]\d*|[0-9A-F]{10})$/;
const DRAW_PREVIEW_SIZE = 18;
const DRAW_ADMIN_URL = "https://www.deiralahmar.com/admin";
const DRAW_LOGIN_TTL = 300;
const DRAW_SESSION_TTL = 21600;
const DRAW_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const DRAW_MAX_LOGIN_FAILURES = 8;
const DRAW_LOGIN_WINDOW_MS = 15 * 60 * 1000;

function doGet(e) {
  const state = e?.parameter?.adminState ?? "";
  if (!DRAW_TOKEN_PATTERN.test(state)) {
    return ContentService.createTextOutput(`Open Christmas Draw at ${DRAW_ADMIN_URL}`);
  }

  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  try {
    requireDrawAdmin_();
    const code = newDrawToken_();
    CacheService.getScriptCache().put(`draw-login:${code}`, state, DRAW_LOGIN_TTL);
    return drawSignInPage_(`${DRAW_ADMIN_URL}/session?state=${state}&amp;code=${code}`, "Continue to Christmas Draw");
  } catch (error) {
    console.error(error);
    return ContentService.createTextOutput(`Start at ${DRAW_ADMIN_URL} and sign in with the Google account that owns the registration spreadsheet.`);
  }
}

function drawSignInPage_(href, label) {
  return HtmlService.createHtmlOutput(`<!doctype html><html lang="en"><body style="color-scheme:dark;background:#101a14;color:#fffaf0;font:16px system-ui;text-align:center;padding:4rem 1rem"><h1>Christmas Draw</h1><a style="color:#f2c96b" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a></body></html>`)
    .setTitle("Christmas Draw sign-in")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function newDrawToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
}

function drawAdminRequest_(params) {
  const denied = { ok: false, code: "UNAUTHORIZED" };
  try {
    const cache = CacheService.getScriptCache();
    const properties = PropertiesService.getScriptProperties();
    const credential = drawPassword_(properties);
    if (params.adminAction === "passwordInfo") {
      const limit = drawLoginLimit_(properties, Date.now());
      return jsonResponse({ ok: true, salt: credential?.salt ?? "", limited: limit.failures >= DRAW_MAX_LOGIN_FAILURES });
    }
    if (params.adminAction === "login") return jsonResponse(verifyDrawPassword_(params, cache, properties, denied));
    if (params.adminAction === "exchange") {
      if (!DRAW_TOKEN_PATTERN.test(params.state) || !DRAW_TOKEN_PATTERN.test(params.code)) return jsonResponse(denied);
      const key = `draw-login:${params.code}`;
      if (cache.get(key) !== params.state) return jsonResponse(denied);
      return withRegistrationLock(() => {
        if (cache.get(key) !== params.state) return jsonResponse(denied);
        const session = createDrawSession_(cache, "organizer");
        cache.remove(key);
        return jsonResponse(session);
      });
    }

    if (!DRAW_TOKEN_PATTERN.test(params.session)) return jsonResponse(denied);
    const sessionKey = `draw-session:${params.session}`;
    const kind = cache.get(sessionKey);
    const googleOrganizer = kind === "organizer";
    if (!googleOrganizer && (!credential || kind !== `password:${credential.salt}`)) return jsonResponse(denied);

    if (params.adminAction === "logout") {
      cache.remove(sessionKey);
      return jsonResponse({ ok: true });
    }
    if (params.adminAction === "passwordSetup" || params.adminAction === "passwordSet") {
      if (!googleOrganizer) return jsonResponse(denied);
      if (params.adminAction === "passwordSetup") return jsonResponse({ ok: true });
      if (!DRAW_TOKEN_PATTERN.test(params.salt) || !DRAW_TOKEN_PATTERN.test(params.proof)) return jsonResponse(denied);
      return withRegistrationLock(() => {
        if (cache.get(sessionKey) !== "organizer") return jsonResponse(denied);
        properties.setProperty(DRAW_PASSWORD_PROPERTY, JSON.stringify({ salt: params.salt, digest: drawPasswordDigest_(params.proof) }));
        properties.deleteProperty(DRAW_LOGIN_LIMIT_PROPERTY);
        cache.remove(sessionKey);
        return jsonResponse({ ok: true });
      });
    }

    const spreadsheet = registrationSpreadsheet_();
    switch (params.adminAction) {
      case "state": return jsonResponse({ ok: true, state: getDrawState_(spreadsheet), googleOrganizer });
      case "draw": return jsonResponse({ ok: true, state: drawRegistrationWinner_(spreadsheet) });
      default: return jsonResponse({ ok: false, code: "INVALID_ACTION" });
    }
  } catch (error) {
    console.error(error);
    return jsonResponse({ ok: false, code: "DRAW_UNAVAILABLE" });
  }
}

function createDrawSession_(cache, kind) {
  const session = newDrawToken_();
  cache.put(`draw-session:${session}`, kind, DRAW_SESSION_TTL);
  return { ok: true, session, maxAge: DRAW_SESSION_TTL };
}

function drawPassword_(properties) {
  const value = properties.getProperty(DRAW_PASSWORD_PROPERTY);
  return value ? JSON.parse(value) : null;
}

function drawPasswordDigest_(proof) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, proof)
    .map(byte => (byte & 255).toString(16).padStart(2, "0")).join("");
}

function drawLoginLimit_(properties, now) {
  const saved = properties.getProperty(DRAW_LOGIN_LIMIT_PROPERTY);
  const previous = saved ? JSON.parse(saved) : null;
  return previous && previous.resetAt > now ? previous : { failures: 0, resetAt: now + DRAW_LOGIN_WINDOW_MS };
}

function verifyDrawPassword_(params, cache, properties, denied) {
  if (!DRAW_TOKEN_PATTERN.test(params.salt) || !DRAW_TOKEN_PATTERN.test(params.proof)) return denied;
  return withRegistrationLock(() => {
    const credential = drawPassword_(properties);
    if (!credential || params.salt !== credential.salt) return denied;

    const limit = drawLoginLimit_(properties, Date.now());
    if (limit.failures >= DRAW_MAX_LOGIN_FAILURES) return { ok: false, code: "RATE_LIMITED" };

    const candidate = drawPasswordDigest_(params.proof);
    let difference = 0;
    for (let i = 0; i < candidate.length; i++) difference |= candidate.charCodeAt(i) ^ credential.digest.charCodeAt(i);
    if (difference !== 0) {
      limit.failures += 1;
      properties.setProperty(DRAW_LOGIN_LIMIT_PROPERTY, JSON.stringify(limit));
      return denied;
    }
    properties.deleteProperty(DRAW_LOGIN_LIMIT_PROPERTY);
    return createDrawSession_(cache, `password:${credential.salt}`);
  });
}

function getDrawState_(spreadsheet) {
  return withRegistrationLock(() => {
    const { codes } = drawRegistrations_(spreadsheet);
    const eligibleCount = codes.length;
    const history = drawHistorySheet_(spreadsheet);
    return { eligibleCount, winner: latestDrawWinner_(history), preview: sampleDrawCodes_(codes) };
  });
}

function drawRegistrationWinner_(spreadsheet) {
  return withRegistrationLock(() => {
    let history = drawHistorySheet_(spreadsheet);
    const { codes, entries } = drawRegistrations_(spreadsheet);
    const state = chooseDrawWinner_(codes);
    if (!state.winner) return { ...state, winner: latestDrawWinner_(history) };

    if (!history) history = spreadsheet.insertSheet(DRAW_HISTORY_SHEET_NAME);
    const lastRow = history.getLastRow();
    if (lastRow === 0) history.appendRow(DRAW_HISTORY_HEADERS);
    if (lastRow < 2) {
      const previousWinner = legacyDrawWinner_();
      if (previousWinner) appendDrawWinner_(history, previousWinner);
    }
    appendDrawWinner_(history, state.winner);
    return { ...state, winner: { ...state.winner, name: winnerName_(entries, state.winner.code) } };
  });
}

function drawHistorySheet_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(DRAW_HISTORY_SHEET_NAME);
  if (sheet && sheet.getLastRow() > 0) {
    const [headers] = sheet.getRange(1, 1, 1, DRAW_HISTORY_HEADERS.length).getValues();
    if (DRAW_HISTORY_HEADERS.some((header, index) => headers[index] !== header)) {
      throw new Error("The Draw History tab has unexpected column headers.");
    }
  }
  return sheet;
}

function latestDrawWinner_(history) {
  const lastRow = history?.getLastRow() ?? 0;
  if (lastRow < 2) return legacyDrawWinner_();
  const [[code, eligibleCount, drawnAt]] = history.getRange(lastRow, 1, 1, DRAW_HISTORY_HEADERS.length).getValues();
  return { code, eligibleCount, selectedAt: drawnAt.toISOString() };
}

function appendDrawWinner_(history, winner) {
  history.appendRow([winner.code, winner.eligibleCount, new Date(winner.selectedAt)]);
}

function chooseDrawWinner_(codes) {
  const eligibleCount = codes.length;
  if (eligibleCount === 0) return { eligibleCount, winner: null, preview: [] };

  const [code] = codes.splice(uniformDrawIndex_(eligibleCount), 1);
  const winner = { code, eligibleCount, selectedAt: new Date().toISOString() };
  return { eligibleCount, winner, preview: sampleDrawCodes_(codes) };
}

// The reel uses a short sample. The official selection uses the entire pool.
function sampleDrawCodes_(codes) {
  const preview = [];
  while (codes.length && preview.length < DRAW_PREVIEW_SIZE) {
    const picked = uniformDrawIndex_(codes.length);
    preview.push(codes[picked]);
    codes[picked] = codes[codes.length - 1];
    codes.pop();
  }
  return preview;
}

function requireDrawAdmin_() {
  const visitor = Session.getActiveUser().getEmail().trim().toLowerCase();
  const deployer = Session.getEffectiveUser().getEmail().trim().toLowerCase();
  if (!visitor || visitor !== deployer) throw new Error("Organizer access is required.");

  const spreadsheet = registrationSpreadsheet_();
  const owner = spreadsheet.getOwner()?.getEmail().trim().toLowerCase();
  if (visitor !== owner) throw new Error("Organizer access is required.");
  return spreadsheet;
}

function drawRegistrations_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error("The Registrations tab is unavailable.");
  if (sheet.getLastRow() < 2) return { codes: [], entries: [] };

  const { codesByPhone, entries } = readRegistrationHistory_(sheet);
  return { codes: [...codesByPhone.values()].filter(code => DRAW_CODE_PATTERN.test(code)), entries };
}

function winnerName_(entries, winningCode) {
  let name = "";
  let latestTime = -Infinity;
  for (const entry of entries) {
    if (entry.code !== winningCode || !entry.phone || !entry.name) continue;
    const timestamp = new Date(entry.timestamp).getTime();
    const time = Number.isNaN(timestamp) ? -Infinity : timestamp;
    if (time >= latestTime) {
      name = entry.name;
      latestTime = time;
    }
  }
  return name;
}

function legacyDrawWinner_() {
  const stored = PropertiesService.getScriptProperties().getProperty(LEGACY_DRAW_RESULT_PROPERTY);
  if (!stored) return null;

  const state = JSON.parse(stored);
  // Earlier deployments saved the winner directly, before reel previews were recorded.
  return state.winner ?? state;
}

function uniformDrawIndex_(length) {
  // Use the first 32 random UUID bits. Reject the partial bucket to avoid modulo bias.
  const range = 0x100000000;
  const cutoff = range - (range % length);
  let sample;
  do {
    sample = Number.parseInt(Utilities.getUuid().slice(0, 8), 16);
  } while (sample >= cutoff);
  return sample % length;
}

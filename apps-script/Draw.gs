const DRAW_RESULT_PROPERTY = "CHRISTMAS_DRAW_RESULT";
const DRAW_CODE_PATTERN = /^DA-(?:[1-9]\d*|[0-9A-F]{10})$/;
const FICTIONAL_PHONE_PATTERN = /^1[2-9]\d{2}55501\d{2}$/;
const DRAW_PREVIEW_SIZE = 18;
const DRAW_ADMIN_URL = "https://deiralahmar.vercel.app/admin";
const DRAW_LOGIN_TTL = 300;
const DRAW_SESSION_TTL = 21600;
const DRAW_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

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
    if (params.adminAction === "exchange") {
      if (!DRAW_TOKEN_PATTERN.test(params.state) || !DRAW_TOKEN_PATTERN.test(params.code)) return jsonResponse(denied);
      const key = `draw-login:${params.code}`;
      if (cache.get(key) !== params.state) return jsonResponse(denied);
      return withRegistrationLock(() => {
        if (cache.get(key) !== params.state) return jsonResponse(denied);
        const session = newDrawToken_();
        cache.put(`draw-session:${session}`, "organizer", DRAW_SESSION_TTL);
        cache.remove(key);
        return jsonResponse({ ok: true, session, maxAge: DRAW_SESSION_TTL });
      });
    }

    if (!DRAW_TOKEN_PATTERN.test(params.session) || cache.get(`draw-session:${params.session}`) !== "organizer") {
      return jsonResponse(denied);
    }

    const spreadsheet = registrationSpreadsheet_();
    switch (params.adminAction) {
      case "state": return jsonResponse({ ok: true, state: getDrawState_(spreadsheet) });
      case "draw": return jsonResponse({ ok: true, state: drawRegistrationWinner_(spreadsheet) });
      default: return jsonResponse({ ok: false, code: "INVALID_ACTION" });
    }
  } catch (error) {
    console.error(error);
    return jsonResponse({ ok: false, code: "DRAW_UNAVAILABLE" });
  }
}

function getDrawState_(spreadsheet) {
  return withRegistrationLock(() => savedDrawState_(PropertiesService.getScriptProperties()) ?? {
    eligibleCount: drawEntryCodes_(spreadsheet).length,
    winner: null,
    preview: [],
  });
}

function drawRegistrationWinner_(spreadsheet) {
  return withRegistrationLock(() => {
    const properties = PropertiesService.getScriptProperties();
    const saved = savedDrawState_(properties);
    if (saved) return saved;

    const codes = drawEntryCodes_(spreadsheet);
    const eligibleCount = codes.length;
    if (eligibleCount === 0) return { eligibleCount, winner: null, preview: [] };

    const [code] = codes.splice(uniformDrawIndex_(eligibleCount), 1);
    const winner = { code, eligibleCount, selectedAt: new Date().toISOString() };

    // A short shuffled sample drives the reel. The recorded winner came from the full pool.
    const preview = [];
    while (codes.length && preview.length < DRAW_PREVIEW_SIZE) {
      const picked = uniformDrawIndex_(codes.length);
      preview.push(codes[picked]);
      codes[picked] = codes[codes.length - 1];
      codes.pop();
    }
    const state = { eligibleCount, winner, preview };
    properties.setProperty(DRAW_RESULT_PROPERTY, JSON.stringify(state));
    return state;
  });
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

function drawEntryCodes_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error("The Registrations tab is unavailable.");
  if (sheet.getLastRow() < 2) return [];

  const { codesByPhone } = readRegistrationHistory_(sheet);
  const codes = [];
  for (const [phone, code] of codesByPhone) {
    if (!FICTIONAL_PHONE_PATTERN.test(phone) && DRAW_CODE_PATTERN.test(code)) codes.push(code);
  }
  return codes;
}

function savedDrawState_(properties) {
  const stored = properties.getProperty(DRAW_RESULT_PROPERTY);
  if (!stored) return null;

  const state = JSON.parse(stored);
  // Earlier deployments saved the winner directly, before reel previews were recorded.
  return state.winner ? state : { eligibleCount: state.eligibleCount, winner: state, preview: [] };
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

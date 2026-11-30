const DRAW_RESULT_PROPERTY = "CHRISTMAS_DRAW_RESULT";
const DRAW_CODE_PATTERN = /^DA-(?:[1-9]\d*|[0-9A-F]{10})$/;
const FICTIONAL_PHONE_PATTERN = /^1[2-9]\d{2}55501\d{2}$/;
const DRAW_PREVIEW_SIZE = 18;

function doGet() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  try {
    requireDrawAdmin_();
    return HtmlService.createHtmlOutputFromFile("Admin")
      .setTitle("Christmas Draw | Deir El Ahmar")
      .addMetaTag("viewport", "width=device-width, initial-scale=1, viewport-fit=cover");
  } catch (error) {
    console.error(error);
    return ContentService.createTextOutput("Open the draw with the Google account that owns the registration spreadsheet.");
  }
}

function getDrawState() {
  const spreadsheet = requireDrawAdmin_();
  return withRegistrationLock(() => savedDrawState_(PropertiesService.getScriptProperties()) ?? {
    eligibleCount: drawEntryCodes_(spreadsheet).length,
    winner: null,
    preview: [],
  });
}

function drawRegistrationWinner() {
  const spreadsheet = requireDrawAdmin_();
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

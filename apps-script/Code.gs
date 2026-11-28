const SHEET_NAME = "Registrations";
const HEADERS = ["Name", "Phone", "Age", "Town", "Email", "Timestamp"];
const REGISTRATION_HEADERS = ["Registration Code", "Registration Date (Beirut)"];
const REGISTRATION_COLUMN = HEADERS.length + 1;
const REQUIRED_FIELDS = ["name", "phone", "age", "town"];
const MAX_LENGTH = 254;
const REGISTRATION_TIME_ZONE = "Asia/Beirut";
const SPREADSHEET_ID_PROPERTY = "REGISTRATION_SPREADSHEET_ID";

function configureRegistrationSheet() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet?.getSheetByName(SHEET_NAME)) {
    throw new Error("Open the Apps Script editor from the spreadsheet with the Registrations tab.");
  }
  PropertiesService.getScriptProperties().setProperty(SPREADSHEET_ID_PROPERTY, spreadsheet.getId());
}

function backfillRegistrationCodes() {
  withRegistrationLock(() => prepareRegistrationHistory(getSheet()));
}

function doPost(e) {
  const params = e?.parameter ?? {};
  if (REQUIRED_FIELDS.some((field) => !params[field])) {
    return jsonResponse({ ok: false, error: "Missing required fields" });
  }

  const phone = normalizePhone(params.phone);
  if (!phone) {
    return jsonResponse({ ok: false, code: "INVALID_PHONE", error: "Enter a valid phone number." });
  }

  try {
    return withRegistrationLock(() => {
      const sheet = getSheet();
      const { entries, codesByPhone, phonesByCode } = prepareRegistrationHistory(sheet);
      const timestamp = new Date();
      const today = registrationDay(timestamp);

      if (entries.some((entry) => entry.phone === phone && entry.day === today)) {
        return jsonResponse({
          ok: false,
          code: "DUPLICATE_PHONE",
          error: "This phone number is already registered today. You can register again tomorrow.",
        });
      }

      const registrationCode = getOrCreateCode(phone, codesByPhone, phonesByCode);
      sheet.appendRow([
        asText(params.name),
        asText(params.phone),
        asText(params.age),
        asText(params.town),
        asText(params.email),
        timestamp,
        registrationCode,
        asText(today),
      ]);
      return jsonResponse({ ok: true, registrationCode });
    });
  } catch (error) {
    console.error(error);
    return jsonResponse({ ok: false, error: "Registration could not be saved. Please try again." });
  }
}

function withRegistrationLock(operation) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return operation();
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function prepareRegistrationHistory(sheet) {
  const lastRow = sheet.getLastRow();
  const columnCount = HEADERS.length + REGISTRATION_HEADERS.length;
  const [headers, ...rows] = sheet.getRange(1, 1, lastRow, columnCount).getValues();

  REGISTRATION_HEADERS.forEach((header, index) => {
    const column = REGISTRATION_COLUMN + index;
    if (headers[column - 1] === header) return;
    if (!sheet.getRange(1, column, lastRow).isBlank()) {
      throw new Error(`Column ${column} must be blank or headed "${header}".`);
    }
  });

  const entries = rows.map(([, savedPhone, , , , timestamp, code, savedDay]) => {
    const dayText = String(savedDay).replace(/^'/, "");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(dayText) ? dayText : registrationDay(timestamp);
    return { phone: normalizePhone(savedPhone), code, day, savedDay };
  });

  // Load existing assignments before filling gaps, even when the sheet has been sorted.
  const codesByPhone = new Map();
  const phonesByCode = new Map();
  entries.forEach(({ phone, code }, index) => {
    if (!code) return;
    const assignedPhone = phonesByCode.get(code);
    const assignedCode = codesByPhone.get(phone);
    if (phone && ((assignedPhone && assignedPhone !== phone) || (assignedCode && assignedCode !== code))) {
      throw new Error(`Conflicting registration code on row ${index + 2}.`);
    }
    if (phone) codesByPhone.set(phone, code);
    phonesByCode.set(code, assignedPhone || phone);
  });

  let needsBackfill = false;
  const backfill = entries.map(({ phone, code, day, savedDay }) => {
    const registrationCode = code || (phone ? getOrCreateCode(phone, codesByPhone, phonesByCode) : "");
    if (registrationCode !== code || (day && !savedDay)) needsBackfill = true;
    return [registrationCode, day ? asText(day) : savedDay];
  });

  if (REGISTRATION_HEADERS.some((header, index) => headers[REGISTRATION_COLUMN + index - 1] !== header)) {
    sheet.getRange(1, REGISTRATION_COLUMN, 1, REGISTRATION_HEADERS.length).setValues([REGISTRATION_HEADERS]);
  }
  if (needsBackfill) {
    sheet.getRange(2, REGISTRATION_COLUMN, backfill.length, REGISTRATION_HEADERS.length).setValues(backfill);
  }

  return { entries, codesByPhone, phonesByCode };
}

function getOrCreateCode(phone, codesByPhone, phonesByCode) {
  if (codesByPhone.has(phone)) return codesByPhone.get(phone);

  let code;
  do {
    const suffix = Utilities.getUuid().replace(/-/g, "").slice(0, 10).toUpperCase();
    code = `DA-${suffix}`;
  } while (phonesByCode.has(code));

  codesByPhone.set(phone, code);
  phonesByCode.set(code, phone);
  return code;
}

function normalizePhone(value) {
  const phone = String(value).trim().replace(/^'/, "")
    .replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x0660)
    .replace(/[۰-۹]/g, (digit) => digit.charCodeAt(0) - 0x06f0);
  if (!/^\+?[\d ().-]+$/.test(phone) || phone.length > MAX_LENGTH) return "";

  const digits = phone.replace(/\D/g, "");
  const international = phone.startsWith("+") || digits.startsWith("00");
  const number = phone.startsWith("+") ? digits : digits.replace(/^00/, "");
  if (number.length < 6 || number.length > 15) return "";
  if (international && number.startsWith("0")) return "";

  // Recognize a Lebanese country code even when the international prefix was omitted.
  if (number.startsWith("961") && (international || /^9610?[1-9]\d{6,7}$/.test(number))) {
    return "961" + number.slice(3).replace(/^0/, "");
  }

  // Local numbers default to Lebanon. Strip its optional domestic trunk prefix.
  if (!international) return "961" + number.replace(/^0/, "");
  return number;
}

function registrationDay(timestamp) {
  if (typeof timestamp === "string" && /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)) {
    timestamp = new Date(timestamp);
  }
  return timestamp instanceof Date && !Number.isNaN(timestamp.getTime())
    ? Utilities.formatDate(timestamp, REGISTRATION_TIME_ZONE, "yyyy-MM-dd")
    : "";
}

function getSheet() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty(SPREADSHEET_ID_PROPERTY);
  const spreadsheet = spreadsheetId ? SpreadsheetApp.openById(spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Run configureRegistrationSheet from the Apps Script editor.");
  const sheet = spreadsheet.getSheetByName(SHEET_NAME) || spreadsheet.insertSheet(SHEET_NAME);
  const columnCount = HEADERS.length + REGISTRATION_HEADERS.length;
  const maxColumns = sheet.getMaxColumns();
  if (maxColumns < columnCount) sheet.insertColumnsAfter(maxColumns, columnCount - maxColumns);
  if (sheet.getLastRow() === 0) sheet.appendRow([...HEADERS, ...REGISTRATION_HEADERS]);
  return sheet;
}

function asText(value) {
  return "'" + String(value || "").slice(0, MAX_LENGTH);
}

function jsonResponse(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

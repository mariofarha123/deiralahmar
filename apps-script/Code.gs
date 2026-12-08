const SHEET_NAME = "Registrations";
const CODE_HEADER = "Registration Code";
const RATING_HEADER = "Rating";
const HEADERS = ["Name", "Phone", "Age", "Town", "Email", "Timestamp", CODE_HEADER, RATING_HEADER];
const CODE_COLUMN = HEADERS.indexOf(CODE_HEADER) + 1;
const RATING_COLUMN = HEADERS.indexOf(RATING_HEADER) + 1;
const REQUIRED_FIELDS = ["name", "phone", "age", "town"];
const MAX_LENGTH = 254;
const REGISTRATION_TIME_ZONE = "Asia/Beirut";
const SPREADSHEET_ID_PROPERTY = "REGISTRATION_SPREADSHEET_ID";
const NEXT_CODE_NUMBER_PROPERTY = "NEXT_REGISTRATION_CODE_NUMBER";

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
  if (params.adminAction) return drawAdminRequest_(params);
  if (REQUIRED_FIELDS.some((field) => !params[field])) {
    return jsonResponse({ ok: false, error: "Missing required fields" });
  }

  if (!/^[1-5]$/.test(params.rating ?? "")) {
    return jsonResponse({ ok: false, code: "INVALID_RATING", error: "Choose a rating from 1 to 5 stars." });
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

      if (entries.some((entry) => entry.phone === phone && registrationDay(entry.timestamp) === today)) {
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
        "", // Keep the historical Email column in place.
        timestamp,
        registrationCode,
        Number(params.rating),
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

function readRegistrationHistory_(sheet) {
  const lastRow = sheet.getLastRow();
  const [headers, ...rows] = sheet.getRange(1, 1, lastRow, CODE_COLUMN).getValues();
  const needsCodeHeader = headers[CODE_COLUMN - 1] !== CODE_HEADER;
  if (needsCodeHeader && !sheet.getRange(1, CODE_COLUMN, lastRow).isBlank()) {
    throw new Error(`Column ${CODE_COLUMN} must be blank or headed "${CODE_HEADER}".`);
  }

  const entries = rows.map(([, savedPhone, , , , timestamp, code]) => ({
    phone: normalizePhone(savedPhone),
    timestamp,
    code,
  }));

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

  return { entries, codesByPhone, phonesByCode, needsCodeHeader };
}

function prepareRegistrationHistory(sheet) {
  const { entries, codesByPhone, phonesByCode, needsCodeHeader } = readRegistrationHistory_(sheet);

  let needsBackfill = false;
  const backfill = entries.map(({ phone, code }) => {
    const registrationCode = code || (phone ? getOrCreateCode(phone, codesByPhone, phonesByCode) : "");
    if (registrationCode !== code) needsBackfill = true;
    return [registrationCode];
  });

  if (needsCodeHeader) sheet.getRange(1, CODE_COLUMN).setValue(CODE_HEADER);
  if (needsBackfill) {
    sheet.getRange(2, CODE_COLUMN, backfill.length).setValues(backfill);
  }

  return { entries, codesByPhone, phonesByCode };
}

function getOrCreateCode(phone, codesByPhone, phonesByCode) {
  if (codesByPhone.has(phone)) return codesByPhone.get(phone);

  const properties = PropertiesService.getScriptProperties();
  let nextNumber = properties.getProperty(NEXT_CODE_NUMBER_PROPERTY) ?? "1";
  if (!/^[1-9]\d*$/.test(nextNumber)) {
    throw new Error("The next registration code number must be a positive integer.");
  }

  let code;
  do {
    code = `DA-${nextNumber}`;
    nextNumber = incrementCodeNumber(nextNumber);
  } while (phonesByCode.has(code));

  // Reserve the number before writing the row so it stays reserved if that row is later removed.
  properties.setProperty(NEXT_CODE_NUMBER_PROPERTY, nextNumber);
  codesByPhone.set(phone, code);
  phonesByCode.set(code, phone);
  return code;
}

function incrementCodeNumber(number) {
  const digits = number.split("");
  let index = digits.length - 1;

  while (digits[index] === "9") {
    digits[index] = "0";
    index -= 1;
  }

  if (index < 0) return "1" + digits.join("");
  digits[index] = String(Number(digits[index]) + 1);
  return digits.join("");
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

function registrationSpreadsheet_() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty(SPREADSHEET_ID_PROPERTY);
  const spreadsheet = spreadsheetId ? SpreadsheetApp.openById(spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Run configureRegistrationSheet from the Apps Script editor.");
  return spreadsheet;
}

function getSheet() {
  const spreadsheet = registrationSpreadsheet_();
  const sheet = spreadsheet.getSheetByName(SHEET_NAME) || spreadsheet.insertSheet(SHEET_NAME);
  const maxColumns = sheet.getMaxColumns();
  if (maxColumns < HEADERS.length) sheet.insertColumnsAfter(maxColumns, HEADERS.length - maxColumns);
  const lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.appendRow(HEADERS);
  } else {
    const ratingHeader = sheet.getRange(1, RATING_COLUMN);
    if (ratingHeader.getValue() !== RATING_HEADER) {
      if (!sheet.getRange(1, RATING_COLUMN, lastRow).isBlank()) {
        throw new Error(`Column ${RATING_COLUMN} must be blank or headed "${RATING_HEADER}".`);
      }
      ratingHeader.setValue(RATING_HEADER);
    }
  }
  return sheet;
}

function asText(value) {
  return "'" + String(value || "").slice(0, MAX_LENGTH);
}

function jsonResponse(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

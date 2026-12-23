import type { sheets_v4, drive_v3 } from "googleapis";
import { existsSync, readFileSync } from "fs";
import { AsyncLocalStorage } from "async_hooks";

/** Service-account email for this project's Google Sheets/Drive access. */
const SERVICE_ACCOUNT_EMAIL =
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
  "aic-service-account@aic-nextjs-sheets-db-501208.iam.gserviceaccount.com";

const AUTH_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.file",
];

/**
 * Vercel CPU (Dec 2026): `import { google } from "googleapis"` loads all of Google's 300+ API definitions, and
 * almost every API route imports this module, so each cold start paid for that even when the request never
 * called Google (on PostgreSQL most do not). Only the Sheets and Drive APIs are loaded, and only on first use.
 * Each module also exports the same `auth` helper (JWT, OAuth2) that `google.auth` provides.
 */
type SheetsApi = typeof import("googleapis/build/src/apis/sheets");
type DriveApi = typeof import("googleapis/build/src/apis/drive");
let sheetsApi: Promise<SheetsApi> | undefined;
let driveApi: Promise<DriveApi> | undefined;
function loadSheetsApi(): Promise<SheetsApi> {
  sheetsApi ??= import("googleapis/build/src/apis/sheets").catch((error) => { sheetsApi = undefined; throw error; });
  return sheetsApi;
}
function loadDriveApi(): Promise<DriveApi> {
  driveApi ??= import("googleapis/build/src/apis/drive").catch((error) => { driveApi = undefined; throw error; });
  return driveApi;
}
async function googleAuth() {
  return (await loadSheetsApi()).auth;
}

type AuthClient = Awaited<ReturnType<typeof buildAuthClient>>;
type AuthHelper = SheetsApi["auth"];
/** Clients per loaded auth helper (one per server instance in the app; a fresh one per test harness), then per kind. */
const authClients = new WeakMap<AuthHelper, Map<string, Promise<AuthClient>>>();

/**
 * One auth client per server instance (Vercel CPU, Dec 2026). A new client per call signed a new token request
 * each time (an RSA signature plus a sign-in round trip), and the Sheets mirror runs after every save. A reused
 * client keeps its access token and renews it shortly before it expires. A client that failed to build is not kept.
 */
async function reuse(kind: "service" | "driveUpload", build: (auth: AuthHelper) => Promise<AuthClient> | AuthClient): Promise<AuthClient> {
  const auth = await googleAuth();
  let clients = authClients.get(auth);
  if (!clients) authClients.set(auth, (clients = new Map()));
  const cached = clients.get(kind);
  if (cached) return cached;
  const promise = Promise.resolve().then(() => build(auth));
  clients.set(kind, promise);
  promise.catch(() => { if (clients.get(kind) === promise) clients.delete(kind); });
  return promise;
}

/**
 * Shared Auth client builder used by all Google API wrappers.
 *
 * PREFERRED: Service Account (JWT) — never expires, no refresh token,
 * no `invalid_grant`. Credentials can be supplied three ways, in priority
 * order:
 *
 *   1. GOOGLE_SERVICE_ACCOUNT_KEY  — the full service-account JSON (or a PEM
 *      private key). This is the ONLY portable option for serverless hosts
 *      like Vercel, because it lives in an env var, not the filesystem.
 *   2. GOOGLE_SERVICE_ACCOUNT_KEY_FILE — a PEM/JSON file path. Local-dev
 *      convenience only. It is only used when the file actually EXISTS; if
 *      the variable is set but the file is missing (e.g. stale Vercel
 *      config), auth falls through to the methods above instead of crashing.
 *   3. GOOGLE_PRIVATE_KEY + GOOGLE_SERVICE_ACCOUNT_EMAIL — PEM content in an
 *      env var (also portable).
 *
 * FALLBACK: OAuth2 refresh-token flow (original behavior).
 *
 * The service account must be granted Editor access on the database
 * spreadsheet and the Drive folders used for uploads.
 */
export function createOAuth2Client(): Promise<AuthClient> {
  return reuse("service", buildAuthClient);
}

function buildAuthClient(auth: AuthHelper) {
  const google = { auth };
  const saKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const saEmail =
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || SERVICE_ACCOUNT_EMAIL;
  const saPrivateKey = process.env.GOOGLE_PRIVATE_KEY;
  const saKeyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;

  // 1. GOOGLE_SERVICE_ACCOUNT_KEY — raw service-account JSON (or PEM).
  if (saKey) {
    const trimmed = saKey.trim();
    if (trimmed.startsWith("-----BEGIN")) {
      return new google.auth.JWT({
        email: saEmail,
        key: trimmed.replace(/\\n/g, "\n"),
        scopes: AUTH_SCOPES,
      });
    }
    try {
      const parsed = JSON.parse(trimmed) as {
        client_email?: string;
        private_key: string;
      };
      return new google.auth.JWT({
        email: parsed.client_email || saEmail,
        key: parsed.private_key.replace(/\\n/g, "\n"),
        scopes: AUTH_SCOPES,
      });
    } catch {
      throw new Error(
        "GOOGLE_SERVICE_ACCOUNT_KEY is not valid JSON. Set it to the full service-account JSON (or a PEM private key).",
      );
    }
  }

  // 2. GOOGLE_SERVICE_ACCOUNT_KEY_FILE — local-dev convenience. Only used when
  //    the file exists. On serverless hosts the file is never deployed, so a
  //    configured-but-missing path falls through instead of throwing ENOENT.
  if (saKeyFile) {
    try {
      if (existsSync(saKeyFile)) {
        return buildJWTFromFile(google.auth, saKeyFile, saEmail);
      }
    } catch {
      // File is misconfigured/unreadable — fall through to env credentials.
    }
  }

  // 3. GOOGLE_PRIVATE_KEY + GOOGLE_SERVICE_ACCOUNT_EMAIL.
  if (saEmail && saPrivateKey) {
    return new google.auth.JWT({
      email: saEmail,
      key: saPrivateKey.replace(/\\n/g, "\n"),
      scopes: AUTH_SCOPES,
    });
  }

  // 4. The admin configured file-based auth but the file is missing. Give a
  //    clear fix instead of an opaque ENOENT. Raising here (before the OAuth
  //    fallback) surfaces the real problem; the error message tells them how
  //    to switch to a portable credential.
  if (saKeyFile) {
    throw new Error(
      `GOOGLE_SERVICE_ACCOUNT_KEY_FILE is set to "${saKeyFile}" but the file does not exist on this host. File paths do not work on Vercel/serverless. Set GOOGLE_SERVICE_ACCOUNT_KEY (full service-account JSON) or GOOGLE_PRIVATE_KEY + GOOGLE_SERVICE_ACCOUNT_EMAIL instead, or remove GOOGLE_SERVICE_ACCOUNT_KEY_FILE to use the OAuth fallback.`,
    );
  }

  // ── Fallback: OAuth2 refresh token ──
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    throw new Error(
      "Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET environment variables.",
    );
  }
  if (!process.env.GOOGLE_REFRESH_TOKEN) {
    throw new Error("Missing GOOGLE_REFRESH_TOKEN environment variable.");
  }

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );

  oauth2Client.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
  });

  return oauth2Client;
}

/** Reads a PEM or service-account JSON file and returns a JWT auth client. */
function buildJWTFromFile(auth: AuthHelper, filePath: string, fallbackEmail: string) {
  const google = { auth };
  const raw = readFileSync(filePath, "utf8").trim();
  if (raw.startsWith("{")) {
    const parsed = JSON.parse(raw) as {
      client_email?: string;
      private_key: string;
    };
    return new google.auth.JWT({
      email: parsed.client_email || fallbackEmail,
      key: parsed.private_key.replace(/\\n/g, "\n"),
      scopes: AUTH_SCOPES,
    });
  }
  return new google.auth.JWT({ email: fallbackEmail, key: raw, scopes: AUTH_SCOPES });
}

// values.append guesses where a tab's table starts. With blank cells or blank rows it
// can write a record several columns to the right, where no reader finds it, and still
// report success. This checks where every append landed and moves it back.

const columnIndex = (letters: string) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const columnLetters = (index: number): string => (index < 26 ? "" : columnLetters(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

function parseRange(range: string) {
  const split = range.lastIndexOf("!");
  const tab = split < 0 ? range : range.slice(0, split);
  const [start = "", end = start] = split < 0 ? [] : range.slice(split + 1).split(":");
  const column = (cell: string) => columnIndex(cell.match(/^[A-Za-z]+/)?.[0] ?? "A");
  const row = (cell: string) => Number(cell.match(/\d+$/)?.[0] ?? 0);
  return { tab, title: tab.replace(/^'|'$/g, "").replace(/''/g, "'"), startColumn: column(start), endColumn: column(end), startRow: row(start), endRow: row(end) };
}

async function realign(sheets: sheets_v4.Sheets, spreadsheetId: string, requested: string, written: string): Promise<string> {
  const expected = parseRange(requested).startColumn;
  const at = parseRange(written);
  if (at.startColumn === expected) return written;

  const width = at.endColumn - at.startColumn + 1;
  const problem = `The record was written to the wrong columns (${written}). Do not save it again; send this message to an admin.`;
  // Cells the move would cover, other than the misplaced record itself, must be empty.
  const gapEnd = Math.min(at.startColumn, expected + width) - 1;
  if (at.startColumn < expected) throw new Error(problem);
  const gap = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${at.tab}!${columnLetters(expected)}${at.startRow}:${columnLetters(gapEnd)}${at.endRow}` });
  if (gap.data.values?.some((row) => row.some((cell) => String(cell) !== ""))) throw new Error(problem);

  const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  const sheetId = metadata.data.sheets?.find((sheet) => sheet.properties?.title === at.title)?.properties?.sheetId;
  if (sheetId == null) throw new Error(problem);
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ cutPaste: {
    source: { sheetId, startRowIndex: at.startRow - 1, endRowIndex: at.endRow, startColumnIndex: at.startColumn, endColumnIndex: at.endColumn + 1 },
    destination: { sheetId, rowIndex: at.startRow - 1, columnIndex: expected },
    pasteType: "PASTE_NORMAL",
  } }] } }, { retry: false });
  console.warn(`Sheets append to ${requested} landed at ${written}; moved back to column ${columnLetters(expected)}.`);
  return `${at.tab}!${columnLetters(expected)}${at.startRow}:${columnLetters(expected + width - 1)}${at.endRow}`;
}

export function guardAppends(sheets: sheets_v4.Sheets): sheets_v4.Sheets {
  const values = sheets.spreadsheets.values;
  const append = values.append.bind(values) as (params: sheets_v4.Params$Resource$Spreadsheets$Values$Append, options?: object) => Promise<{ data: sheets_v4.Schema$AppendValuesResponse }>;
  values.append = (async (params: sheets_v4.Params$Resource$Spreadsheets$Values$Append, options?: object) => {
    const response = await append(params, options);
    const updates = response.data?.updates;
    if (updates?.updatedRange && params.spreadsheetId && params.range) {
      updates.updatedRange = await realign(sheets, params.spreadsheetId, params.range, updates.updatedRange);
    }
    return response;
  }) as typeof values.append;
  return sheets;
}

// Google allows a limited number of Sheets reads per minute, and the whole app shares
// that allowance through one account. Reads over the limit wait and try again; screens
// that only display data can also share identical reads for a few seconds.

const SHARE_MS = 10_000;
// Kept under the 30 second request timeout in apiClient.
const RETRY_DELAYS_MS = [2000, 4000, 8000, 10000];
const BUSY_MESSAGE = "Google Sheets is busy. Wait a minute, then try again.";

const sharing = new AsyncLocalStorage<true>();
const sharedReads = new Map<string, { at: number; response: Promise<{ data: unknown }> }>();

/** For display-only reads. Never wrap a read that decides where or what to write. */
export function withSharedReads<T>(run: () => Promise<T>): Promise<T> {
  return sharing.run(true, run);
}

function isOverLimit(error: unknown): boolean {
  const { code, status, message } = (error ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
  return Number(code) === 429 || Number(status) === 429 || /quota exceeded|rate ?limit/i.test(String(message ?? ""));
}

type SheetsCall = (params: object, options?: object) => Promise<{ data: unknown }>;

export function guardReads(sheets: sheets_v4.Sheets, delays: number[] = RETRY_DELAYS_MS): sheets_v4.Sheets {
  // The library's own quick retries of 429 only spend more of the allowance.
  const readOptions = { retryConfig: { statusCodesToRetry: [[100, 199], [408, 408], [500, 599]] } };

  const retried = async (call: SheetsCall, params: object, options?: object) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await call(params, { ...readOptions, ...options });
      } catch (error) {
        if (!isOverLimit(error)) throw error;
        if (attempt >= delays.length) throw Object.assign(new Error(BUSY_MESSAGE, { cause: error }), { status: 429 });
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
  };

  const read = (target: object, method: string) => {
    const methods = target as Record<string, SheetsCall | undefined>;
    const call = methods[method]?.bind(target);
    if (!call) return;
    methods[method] = async (params, options) => {
      if (!sharing.getStore()) return retried(call, params, options);
      const key = `${method}:${JSON.stringify(params)}`;
      let entry = sharedReads.get(key);
      if (!entry || Date.now() - entry.at > SHARE_MS) {
        const created = { at: Date.now(), response: retried(call, params, options) };
        entry = created;
        sharedReads.set(key, created);
        created.response.catch(() => { if (sharedReads.get(key) === created) sharedReads.delete(key); });
      }
      const response = await entry.response;
      return { ...response, data: structuredClone(response.data) };
    };
  };

  const write = (target: object, method: string) => {
    const methods = target as Record<string, SheetsCall | undefined>;
    const call = methods[method]?.bind(target);
    if (!call) return;
    methods[method] = async (params, options) => {
      sharedReads.clear();
      try {
        return await call(params, options);
      } finally {
        sharedReads.clear();
      }
    };
  };

  const { spreadsheets } = sheets;
  read(spreadsheets, "get");
  write(spreadsheets, "batchUpdate");
  for (const method of ["get", "batchGet"]) read(spreadsheets.values, method);
  for (const method of ["append", "update", "batchUpdate", "clear", "batchClear"]) write(spreadsheets.values, method);
  return sheets;
}

const mirrorWindow = new AsyncLocalStorage<true>();

/**
 * Runs `run` with Sheets writes allowed for the Sheets mirror: inside it, a write on PostgreSQL goes
 * through only when its spreadsheet is listed in MIRROR_SPREADSHEET_IDS (comma separated). Everything
 * else, and every other code path, stays refused by protectLiveSheets.
 */
export function withMirrorWrites<T>(run: () => Promise<T>): Promise<T> {
  return mirrorWindow.run(true, run);
}

/** True inside withMirrorWrites: the Sheets mirror is running, so tracker writers that stay off on PostgreSQL may run. */
export function inMirrorWindow(): boolean {
  return mirrorWindow.getStore() === true;
}

function mirrorMayWrite(spreadsheetId: string | undefined): boolean {
  if (!mirrorWindow.getStore() || !spreadsheetId) return false;
  return (process.env.MIRROR_SPREADSHEET_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean).includes(spreadsheetId);
}

/**
 * On Supabase the Sheets are the live production records, not this app's database. Reads are
 * allowed; every write is refused, so a path not yet moved to PostgreSQL fails instead of
 * changing real data. Same rule as the Drive guard below (not tied to APP_ENV).
 */
function protectLiveSheets(sheets: sheets_v4.Sheets): sheets_v4.Sheets {
  if (process.env.DATA_BACKEND !== "postgres") return sheets;
  const refuse = (target: object | undefined, operations: string[]) => {
    for (const operation of operations) {
      if (!target) continue;
      const methods = target as Record<string, ((params: { spreadsheetId?: string }, options?: object) => Promise<unknown>) | undefined>;
      const original = methods[operation]?.bind(target);
      // The Sheets mirror is the one sanctioned writer, and only for the files named in MIRROR_SPREADSHEET_IDS.
      Object.assign(target, {
        [operation]: async (params: { spreadsheetId?: string }, options?: object) => {
          if (original && mirrorMayWrite(params?.spreadsheetId)) return original(params, options);
          throw new Error("Saving to Google Sheets is turned off on the test site.");
        },
      });
    }
  };
  refuse(sheets.spreadsheets, ["batchUpdate", "create"]);
  refuse(sheets.spreadsheets.values, ["append", "update", "batchUpdate", "clear", "batchClear", "batchUpdateByDataFilter", "batchClearByDataFilter"]);
  refuse(sheets.spreadsheets.sheets, ["copyTo"]);
  return sheets;
}

/**
 * Creates an OAuth2 auth client with Sheets-only scope.
 */
export async function getSheetsClient() {
  const [auth, { sheets }] = await Promise.all([createOAuth2Client(), loadSheetsApi()]);
  return protectLiveSheets(guardAppends(guardReads(sheets({ version: "v4", auth }))));
}

/**
 * Creates an OAuth2 auth client with BOTH Sheets and Drive scopes.
 */
export async function getSheetsAndDriveClient(): Promise<{
  sheets: sheets_v4.Sheets;
  drive: drive_v3.Drive;
}> {
  const [auth, { sheets }, { drive }] = await Promise.all([createOAuth2Client(), loadSheetsApi(), loadDriveApi()]);
  return {
    sheets: protectLiveSheets(guardAppends(guardReads(sheets({ version: "v4", auth })))),
    drive: protectExistingDriveFiles(drive({ version: "v3", auth })),
  };
}

/**
 * Creates a Drive client backed by the OAuth2 refresh-token flow.
 *
 * IMPORTANT: Service accounts have NO storage quota, so `drive.files.create`
 * fails with "Service Accounts do not have storage quota". File uploads must
 * act as a real user. This client always uses GOOGLE_CLIENT_ID/SECRET/
 * GOOGLE_REFRESH_TOKEN (the pre-service-account credentials) so created files
 * consume the user's Drive quota.
 */
export async function getDriveUploadClient(): Promise<drive_v3.Drive> {
  if (
    !process.env.GOOGLE_CLIENT_ID ||
    !process.env.GOOGLE_CLIENT_SECRET ||
    !process.env.GOOGLE_REFRESH_TOKEN
  ) {
    throw new Error(
      "Missing GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, or GOOGLE_REFRESH_TOKEN environment variables (required for Drive uploads).",
    );
  }

  const [oauth2Client, { drive }] = await Promise.all([
    reuse("driveUpload", (auth) => {
      const client = new auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
      client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
      return client;
    }),
    loadDriveApi(),
  ]);

  return protectExistingDriveFiles(drive({ version: "v3", auth: oauth2Client }));
}

/**
 * Staging (PostgreSQL) holds records imported from production, so their Drive links point at live
 * files, and it signs in to Drive as a real user. It never changes or deletes one, and new files
 * and copies go only to STAGING_DRIVE_FOLDER_ID, whatever folder the caller asked for (several are
 * live folders written into the code). Without that folder, uploading is refused.
 * It lifts when APP_ENV=production (keep driveIsRestricted in drivePdf.ts in step).
 * The env vars are read directly so scripts can load this module without the database layer.
 */
function protectExistingDriveFiles(drive: drive_v3.Drive): drive_v3.Drive {
  // Production on Supabase (APP_ENV=production) edits and deletes its own Drive files, as the Sheets build did.
  if (process.env.DATA_BACKEND !== "postgres" || process.env.APP_ENV === "production") return drive;
  for (const operation of ["update", "delete"] as const) {
    Object.assign(drive.files, {
      [operation]: async () => { throw new Error(`Changing or deleting an existing Drive file is turned off on staging (files.${operation}).`); },
    });
  }
  for (const operation of ["create", "copy"] as const) {
    const original = (drive.files[operation] as ((params: object, options?: object) => Promise<unknown>) | undefined)?.bind(drive.files);
    if (!original) continue;
    Object.assign(drive.files, {
      [operation]: async (params: { requestBody?: drive_v3.Schema$File }, options?: object) => {
        const folderId = process.env.STAGING_DRIVE_FOLDER_ID?.trim();
        if (!folderId) throw new Error("Uploading to Google Drive is turned off on the test site.");
        // No year or month folders in the test folder: they are searched for under the live parent, so each upload would add another.
        if (params.requestBody?.mimeType === "application/vnd.google-apps.folder") return { data: { id: folderId } };
        return original({ ...params, requestBody: { ...params.requestBody, parents: [folderId] } }, options);
      },
    });
  }
  return drive;
}

/**
 * Month folder names matching the existing Google Drive convention:
 * "<N>. <MONTH>" e.g. "8. AUGUST", "9. SEPTEMBER", "10. OCTOBER".
 * Indexed by Date.getMonth() (0 = January → "1. JANUARY").
 */
export const MONTH_NAMES = [
  "1. JANUARY",
  "2. FEBRUARY",
  "3. MARCH",
  "4. APRIL",
  "5. MAY",
  "6. JUNE",
  "7. JULY",
  "8. AUGUST",
  "9. SEPTEMBER",
  "10. OCTOBER",
  "11. NOVEMBER",
  "12. DECEMBER",
];

/**
 * Escapes a value for use inside a single-quoted Google Drive API `q` query
 * literal. A bare single quote would terminate the string and cause the API
 * to reject the query with "Invalid Value"; escaping it with a backslash keeps
 * the literal intact.
 */
export function escapeDriveQueryValue(value: string): string {
  return value.replace(/'/g, "\\'");
}

/** Returns the ID of the folder named `name` under `parent`, creating it when missing. */
export async function findOrCreateDriveFolder(
  drive: drive_v3.Drive,
  name: string,
  parent: string,
): Promise<string> {
  const list = await drive.files.list({
    q: `'${parent}' in parents and name = '${escapeDriveQueryValue(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id, name)",
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  if (list.data.files && list.data.files.length > 0) {
    return list.data.files[0].id!;
  }
  const created = await drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parent],
    },
    supportsAllDrives: true,
  });
  return created.data.id!;
}

/**
 * Walks a two-level year/month folder hierarchy under `parentId`. Creates
 * missing folders along the way and returns the leaf (month) folder ID.
 *
 * @param drive   Authenticated Drive client (must have write permission).
 * @param parentId  Google Drive folder ID of the parent (e.g. "DELIVERY RECEIPT").
 * @param year      Four-digit year string, e.g. "2026".
 * @param monthName Full English month name, e.g. "September".
 * @returns The Drive file ID of the month folder.
 */
export async function resolveDriveFolderPath(
  drive: drive_v3.Drive,
  parentId: string,
  year: string,
  monthName: string,
): Promise<string> {
  const yearFolderId = await findOrCreateDriveFolder(drive, year, parentId);
  return findOrCreateDriveFolder(drive, monthName, yearFolderId);
}

export async function getDatabaseSpreadsheetId(): Promise<string> {
  const spreadsheetId = process.env.GOOGLE_SHEET_ID_DATABASE;
  if (!spreadsheetId) {
    throw new Error("Missing GOOGLE_SHEET_ID_DATABASE environment variable.");
  }
  return spreadsheetId;
}

export async function getFTISpreadsheetId(): Promise<string> {
  const spreadsheetId = process.env.GOOGLE_SHEET_ID_FTI;
  if (!spreadsheetId) {
    throw new Error("Missing GOOGLE_SHEET_ID_FTI environment variable.");
  }
  return spreadsheetId;
}

/** Spreadsheet for the new schedule-first workflow (3 tabs). */
export async function getNewFlowSpreadsheetId(): Promise<string> {
  const spreadsheetId = process.env.GOOGLE_SHEET_ID_NEWFLOW;
  if (!spreadsheetId) {
    throw new Error("Missing GOOGLE_SHEET_ID_NEWFLOW environment variable.");
  }
  return spreadsheetId;
}

/**
 * Obtains an OAuth access token suitable for fetching the Sheets export URL
 * (e.g. https://docs.google.com/spreadsheets/d/{id}/export?format=pdf) server-side.
 */
export async function getAccessTokenForFetch(): Promise<string> {
  const client = await createOAuth2Client();
  const result = await client.getAccessToken();
  const token = typeof result === "string" ? result : (result?.token ?? null);
  if (!token) {
    throw new Error("Failed to obtain access token for Google Sheets export.");
  }
  return token;
}

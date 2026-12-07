/* eslint-disable @typescript-eslint/no-require-imports -- Isolated route harness. */
// Every API handler needs a login unless it is listed as public here.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const PUBLIC = new Set([
  "GET auth/google", // removed endpoint, answers 410
  "GET auth/google-token", // login-page utility, localhost only
  "POST auth/login",
  "POST auth/logout",
  "POST mobile/login",
  "DELETE fti/save-pdf-to-drive", // answers 405
]);
const METHOD = /^(GET|POST|PUT|PATCH|DELETE)$/;
// Direct session checks, and the shared route wrappers that start with one.
const CHECKS = /\b(requireAuthenticatedSession|requireAdmin\w*|getSession|requireMobile\w*|verifyMobileToken|CRON_SECRET|inventoryRoute|prRoute|require\w*(Session|Auth|Actor|User|Access|Permission|Cron)\w*|authorize\w*)\b/;

function routeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const next = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? routeFiles(next) : entry.name === "route.ts" ? [next] : [];
  });
}

/** Handlers whose code, including local helpers they use, never mentions a login check. */
function unchecked(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const locals = new Map();
  const handlers = [];
  for (const node of source.statements) {
    const exported = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const declared = ts.isFunctionDeclaration(node) ? [node] : ts.isVariableStatement(node) ? node.declarationList.declarations : [];
    for (const item of declared) {
      const name = item.name?.getText();
      locals.set(name, item.getText());
      if (exported && METHOD.test(name)) handlers.push(name);
    }
  }
  return handlers.filter((method) => {
    const used = new Set([method]);
    let text = locals.get(method);
    for (let grew = true; grew;) {
      grew = false;
      for (const [name, body] of locals) {
        if (!used.has(name) && new RegExp(`\b${name}\b`).test(text)) {
          used.add(name);
          text += body;
          grew = true;
        }
      }
    }
    return !CHECKS.test(text);
  }).map((method) => `${method} ${file.replace("src/app/api/", "").replace("/route.ts", "")}`);
}

/** Calls a handler with no session; any other app module it touches is a failure. */
async function callLoggedOut(route, method) {
  const file = `src/app/api/${route}/route.ts`;
  const touched = [];
  const spy = (id) => new Proxy({}, { get: (_, key) => (key === "__esModule" ? true : async () => { touched.push(`${id}.${String(key)}`); return []; }) });
  const refused = () => Response.json({ error: "Authentication required." }, { status: 401 });
  const session = { requireAuthenticatedSession: async () => refused(), getSession: async () => null };
  const mod = { exports: {} };
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", js)((id) => (id === "@/lib/auth/session" ? session : id.startsWith("@/") ? spy(id) : require(id)), mod, mod.exports);
  const request = new Request("http://local/", { method, ...(method === "GET" ? {} : { body: "{}" }) });
  const { error } = console;
  console.error = () => {};
  try {
    const response = await mod.exports[method](request, { params: Promise.resolve({ id: "x" }) });
    return { status: response.status, touched };
  } finally {
    console.error = error;
  }
}

const NEEDS_LOGIN = [
  ["companies/[id]", "PUT"], ["companies/[id]", "DELETE"],
  ["company-contacts/[id]", "PUT"], ["company-contacts/[id]", "DELETE"],
  ["collections/history", "GET"], ["collections/history", "POST"],
  ["collections/scheduled", "GET"], ["collections/scheduled", "POST"], ["collections/scheduled", "PATCH"],
  ["fti/info", "GET"], ["fti/lookup-toll", "POST"], ["calculate-distance", "POST"],
  ["dev/simulate-purchase-order-form", "GET"],
];

async function main() {
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "development"; // the dev simulation only runs there
  for (const [route, method] of NEEDS_LOGIN) {
    assert.deepEqual(await callLoggedOut(route, method), { status: 401, touched: [] }, `${method} ${route} must refuse a logged-out caller before doing anything`);
  }
  process.env.NODE_ENV = env;
  const open = routeFiles("src/app/api").flatMap(unchecked).filter((handler) => !PUBLIC.has(handler));
  assert.deepEqual(open, [], "add a login check, or list the handler as public in this test");
  console.log("require login: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });

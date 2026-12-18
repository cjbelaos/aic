/* eslint-disable @typescript-eslint/no-require-imports -- Isolated harness. */
// Deactivating users, the self / last-admin guards, and user timestamps.
const assert = require("node:assert/strict");
const { createLoader } = require("./proforma-runtime.cjs");

const row = (id, role, status = "") => [id, id, `Name ${id}`, "", "hash", "salt", String(role), "1", "1", "2026-07-04 02:31:54", "2026-12-14 08:07:38", "", "YES", "0917", status];

async function main() {
  let rows = [], mappings = [], failRead = false, written = null, token = "";
  const sheets = { spreadsheets: { values: {
    get: async ({ range }) => { if (failRead) throw new Error("quota"); return { data: { values: structuredClone(range.startsWith("UserApprovers") ? mappings : rows) } }; },
    update: async ({ range, requestBody }) => {
      written = { range, values: requestBody.values[0] };
      rows[Number(range.match(/!A(\d+)/)[1]) - 2] = requestBody.values[0];
    },
  } } };
  const mocks = {
    "@/lib/googleSheets": { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => "db" },
    "next/headers": { cookies: async () => ({ get: () => (token ? { value: token } : undefined) }) },
  };
  // A fresh loader each time, so the 10s users cache never leaks between cases.
  const fresh = () => createLoader(mocks);

  const { userChangeError } = fresh()("src/lib/userGuards.ts");
  const user = (userId, userRoleId, active = true) => ({ userId, userRoleId, active });
  const two = [user("a", 1), user("b", 1), user("c", 2)];
  assert.match(userChangeError(two, "a", "a", { active: false }), /your own account/);
  assert.match(userChangeError(two, "a", "a", { userRoleId: 2 }), /your own role/);
  assert.equal(userChangeError(two, "a", "a", { userRoleId: 1, active: true }), null, "unchanged values are fine");
  assert.equal(userChangeError(two, "a", "b", { active: false }), null);
  const one = [user("a", 1), user("b", 1, false), user("c", 2)];
  assert.match(userChangeError(one, "c", "a", { active: false }), /active administrator/);
  assert.match(userChangeError(one, "c", "a", { userRoleId: 2 }), /active administrator/);
  assert.equal(userChangeError(one, "a", "b", { userRoleId: 2 }), null, "an inactive admin can be demoted");

  const { formatUserTimestamp } = fresh()("src/lib/userDates.ts");
  assert.equal(formatUserTimestamp("2026-12-14 08:07:38"), "Dec 14, 2026, 4:07 PM", "stored UTC shows as Manila time");
  assert.equal(formatUserTimestamp("2026-12-14T23:00:00.000Z"), "Dec 15, 2026, 7:00 AM");
  assert.equal(formatUserTimestamp(""), "—");
  assert.equal(formatUserTimestamp("unknown"), "unknown");

  // The status lives in column O; blank means active.
  rows = [row("a", 1), row("b", 2), row("c", 2, "INACTIVE")];
  let store = fresh()("src/lib/userSheets.ts");
  assert.deepEqual((await store.getUsers()).map((u) => u.active), [true, true, false]);
  await store.updateUser("b", { active: false });
  assert.equal(written.range, "Users!A3:P3");
  assert.equal(written.values[14], "INACTIVE");
  await store.updateUser("b", { fullName: "Renamed" });
  assert.equal(written.values[14], "INACTIVE", "other edits keep the status");
  await store.updateUser("b", { active: true });
  assert.equal(written.values[14], "");

  // A deactivated user's existing session stops working.
  rows = [row("a", 1), row("c", 2, "INACTIVE")];
  const session = (userId) => {
    const lib = fresh()("src/lib/auth/session.ts");
    token = lib.createSessionToken({ userId, username: userId, userRoleId: 2 });
    return lib.getSession();
  };
  assert.equal((await session("a"))?.userId, "a");
  assert.equal(await session("c"), null);
  failRead = true;
  assert.equal((await session("a"))?.userId, "a", "a failed sheet read does not sign everyone out");
  failRead = false;

  // An approver can't be deactivated while an active user still depends on them.
  rows = [row("a", 1), row("boss", 2), row("staff", 2), row("gone", 2, "INACTIVE")];
  const deactivate = async (id) => {
    const load = fresh();
    token = load("src/lib/auth/session.ts").createSessionToken({ userId: "a", username: "a", userRoleId: 1 });
    const { PUT } = load("src/app/api/users/[id]/route.ts");
    const request = new Request("http://test", { method: "PUT", body: JSON.stringify({ active: false }) });
    const response = await PUT(request, { params: Promise.resolve({ id }) });
    return { status: response.status, ...(await response.json()) };
  };
  mappings = [["m1", "1", "staff", "boss", "1", "FTI"]];
  const blocked = await deactivate("boss");
  assert.equal(blocked.status, 400);
  assert.match(blocked.error, /approver for Name staff/);
  mappings = [["m1", "1", "gone", "boss", "1", "FTI"]];
  assert.equal((await deactivate("boss")).status, 200, "a mapping for an inactive requester does not block");

  console.log("user access: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });

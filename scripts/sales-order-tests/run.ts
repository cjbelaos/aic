// Phase 1/2 focused test runner. Run with:
//   node scripts/sales-order-tests/run.ts
// (Node 24 natively executes .ts; add --disable-warning=MODULE_TYPELESS_PACKAGE_JSON to silence the ESM detection notice).

import "./money-test.ts";
import "./domain-test.ts";
import "./validation-test.ts";
import "./quotation-reference-test.ts";
import "./quotation-conversion-test.ts";
import "./catalog-binding-test.ts";
import "./invoice-filters-test.ts";
import "./billing-test.ts";
import "./recommended-by-test.ts";
import "./route-discount-wiring-test.ts";

console.log("All sales-order focused tests passed.");

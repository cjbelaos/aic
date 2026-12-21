# AIC Expense Analytics

Draft for review • 21 December 2026

## Purpose and entry points

Managers and executives need to monitor After Sales spending, investigate individual receipts and compare expenses with requested funds. Add Reports in the sidebar with Expense Analytics and Shared Reports. Keep liquidation editing and approval in the existing workflow.

## Report experience

Open Executive Summary first. Show department, period, date basis, status, source, last refresh or snapshot time and currency. Start with After Sales when authorized, otherwise the user's department. Proposed defaults are current month, receipt date, approved and All Sources. Allow one or multiple departments within scope.

Show total spend, gas, toll, miscellaneous, budget utilization, trend, category shares, top employees and items for review. Selecting a figure opens Detailed Analytics with the same filters and the selected measure. Back restores the summary. On phones stack cards and use expandable rows. Shared views omit internal navigation.

Detailed Analytics provides employee, fuel, miscellaneous, budget and audit views. Support employee and category filters, description search, expand all, collapse all and four groupings.

| Group | Expand in order |
| --- | --- |
| Employee (default) | Employee → Gas, Toll or Miscellaneous → misc category where applicable → receipts |
| Category | Category → employee → receipts |
| Month | Month → employee → category → receipts |
| FTI | Control number → employee → category → receipts. Group Other by liquidation ID |

Show amounts and receipt counts. Receipt rows include date, description, category, amount and available references. Open images only with permission. Include miscellaneous totals by employee and a category matrix. Report fuel spend by employee and FTI. Label counts as distinct FTIs until trip semantics are verified.

## Calculation contract

Use one server-side report model for the dashboard, shared views and exports. Read existing liquidation, receipt, employee, miscellaneous and FTI records through the application's active data services. Enforce scope before aggregating. Sum each receipt item once in integer centavos. Never add parent totals to receipts.

- All Sources combines FTI-linked and Other Liquidation. A nonempty control number indicates FTI-linked even if the FTI cannot be resolved. Other uses the manually entered requested amount.
- Attribute spend to the liquidation owner. Proposed department basis is the owner's current department. Transfers can change historical live results. Exclude unresolved owners from scoped results and report data quality issues only to authorized administrators.
- Resolve receipt codes through Miscellaneous master data. Align fuel/gasoline and toll/RFID with the existing print mapping. Verify codes before release. All remaining items roll into Miscellaneous by category. Keep unknown codes visible under Unclassified within Miscellaneous.
- Use inclusive Manila calendar dates. Receipt Date selects individual rows. Approval Date and Liquidation Creation Date select whole liquidations by their respective dates. Exclude missing basis dates with a count. Show pending and rejected amounts separately from approved actuals.
- Compare against the previous period by default, previous year, custom dates or none. Match elapsed days for ongoing periods, capped at the comparison period end. Show absolute change and percentage relative to baseline. Show N/A for zero baseline. Apply the same scope, basis and filters to both periods.

### Budget and returns

Proposed rule for cross-month reports — keep spend on the selected date basis. Show Budget vs Actual and Cash Returns as separate whole-record panels by approval date, explicitly labeled. Never compare a partial receipt selection with a full advance. Employee, department and source apply. Category and text filters affect receipt analysis only. Show the panel's effective filters in exports too.

Compare each resolved FTI request once against all associated approved liquidations. Flag ambiguous matches and incomplete records for reconciliation. Compare Other per liquidation. Overrun equals actual less requested when positive. Utilization equals comparable actuals divided by comparable requested funds. Exclude missing or zero denominators from utilization and show exclusions. Requested funds are not proof of cash disbursement.

Use existing liquidation return rules and access checks. For approved records with known advances, show positive advance less spend as due. Both return date and evidence are required for recorded returns. Distinguish unrecorded, returned, unavailable and not applicable. Suppress ambiguous repeated advances. Never subtract returns from receipt spend.

### Insights and audit

Calculate period movement, largest spender, leading category, fuel share, overruns and unrecorded returns without AI. Link each observation to supporting authorized rows. Flag missing images and possible duplicate nonblank receipt references with matching date and amount. Flags prompt review only. Enable unusual spending and late submission rules only after defining historical baselines, minimum samples and due dates. Omit unsupported metrics and explain missing data.

## Access and sharing

Manager, Superadmin and higher authorized positions may view, export and share. Proposed mapping gives managers their own department and own links, Superadmins and verified executive roles all departments and all links. Verify position mapping against AIC before release. Use the server session and explicit Superadmin check. Deny unknown positions by default.

| Mode | Behavior |
| --- | --- |
| Snapshot | Freeze permitted data, filters, comparison and insights at creation. Allow regrouping within those records |
| Live Report | Refresh data on open within fixed filters and authorized comparison windows |
| Executive Dashboard | Reusable live link with selectable periods and departments inside its configured scope |

Generate a one-click link without login, PIN or OTP. Anyone with the active URL can access its permitted content. Show that warning before creation. Allow one, several or all authorized departments. Proposed safeguard freezes department IDs at creation so new departments require an explicit update.

Configure name, default period, department, permitted date range, expiry, period changes, grouping, employee detail, transaction descriptions, receipts, Excel, PDF and printing. Default receipt images and receipt links off. Proposed expiry is seven days for individual reports and renewable 30 days for executive links, with explicit no-expiry available. Print permission controls the app action only. Downloaded files cannot be recalled.

Persist link settings, creator, token digest, lifecycle dates, permissions and optional frozen report data separately from source records. Generate opaque random tokens. Avoid raw tokens in logs, third-party requests and referrers. Use private no-store responses and disable indexing. Validate token, expiry, revocation, creator's continuing access and requested scope on every request, including downloads and image retrieval. Never return unrestricted source URLs or hidden fields. Fail closed on permission loss. Keep snapshot data immutable while access remains revocable.

Shared Reports supports preview, copy at creation, regeneration invalidating the previous URL, expiry extension, revocation, view count and access timestamps. Counts do not establish viewer identity. Keep the same server restrictions on direct requests and on-screen controls.

## Export contract

Offer Excel, PDF and Print with Current View, Complete Report and Custom selection. Complete means all permitted sections within active filters. Support charts, rule-based insights, company logo and authorized receipt links. Use the same totals, effective filters and generation time across formats.

Excel sheets — Executive Summary, Employee Breakdown, Gas Expenses, Toll Expenses, Miscellaneous Matrix, Monthly Trends, Period Comparison, Budget vs Actual, Cash Returns, Audit Exceptions, FTI Breakdown and Detailed Transactions. Use numeric PHP amounts, totals, filters, frozen headers and safe text cells. PDF and print use repeated headers, page numbers and readable paginated tables.

## Acceptance checks

1. A November 30 fuel receipt of ₱800 and December 1 parking receipt of ₱200 approved December 5 yield December receipt spend of ₱200, December approval spend of ₱1,000 and a single budget comparison against ₱1,000 actuals.
2. Adding an approved December Other receipt of ₱300 yields ₱500 December receipt spend across both sources. Each grouping and export reconciles to that total.
3. A missing FTI remains in actuals with unavailable budget. Unknown categories remain in totals. Zero baselines never produce infinite percentage changes.
4. A later approval changes live totals while the snapshot remains fixed. Revoked, expired and out-of-scope requests cannot retrieve rows, images or exports.
5. Test manager and executive permissions, disabled downloads, mobile drill-down, all four comparisons, source filters and all three export formats against the same fixtures.

## Review before implementation

Confirm the proposed department attribution, approval-date budget panels and sharing defaults. Validate role mapping, real category codes, FTI cardinality, receipt access and snapshot storage against the active application. Customer profitability and distance-based efficiency remain outside this release.

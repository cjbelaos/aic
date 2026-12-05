// Whether Delivery Receipts take stock out of inventory. While false, DRs are
// saved with no warehouse (outside inventory) and skip the stock check; DRs that
// already deducted keep their warehouse. Before setting it back to true, plan a
// fresh opening count. No imports: the release forms and test scripts load this.
export const DR_STOCK_DEDUCTION: boolean = false;

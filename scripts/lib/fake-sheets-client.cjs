/* eslint-disable @typescript-eslint/no-require-imports -- Test double for the googleapis Sheets client. */
// An in-memory Sheets API, enough for the tracker writers: spreadsheets.get / batchUpdate and values.get / batchGet /
// update / batchUpdate / append. Cells hold a string or number; a formula cell is { f: "=...", v: shownValue }.
// Writes are refused unless `windowOpen()` says the mirror's write window is open.
function createFakeSheetsClient({ windowOpen = () => true } = {}) {
  const books = new Map(); // spreadsheetId -> { tabs: [{ sheetId, title, rows: any[][], rowCount, columnCount }] }
  const log = { writes: [], reads: 0 };

  const col = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  function parseRange(book, a1) {
    const m = /^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/.exec(a1);
    if (!m) throw new Error(`fake sheets: cannot parse range ${a1}`);
    const title = (m[1] ?? m[2]).replace(/''/g, "'");
    const tab = book.tabs.find((t) => t.title === title);
    if (!tab) throw new Error(`Unable to parse range: ${a1}`);
    const cells = /^([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/.exec(m[3]);
    if (!cells) throw new Error(`fake sheets: cannot parse cells ${m[3]}`);
    const [, c1, r1, c2, r2] = cells;
    return { tab, r0: r1 ? Number(r1) - 1 : 0, c0: col(c1), r1: r2 ? Number(r2) - 1 : r1 && !c2 ? Number(r1) - 1 : tab.rows.length - 1, c1: c2 ? col(c2) : col(c1) };
  }
  const shown = (cell, render) => (cell && typeof cell === 'object' ? (render === 'FORMULA' ? cell.f : cell.v) : cell);
  function read(spreadsheetId, a1, render) {
    log.reads++;
    const r = parseRange(books.get(spreadsheetId), a1);
    const out = [];
    for (let row = r.r0; row <= r.r1; row++) {
      const cells = [];
      for (let c = r.c0; c <= r.c1; c++) {
        const v = shown(r.tab.rows[row]?.[c], render);
        cells.push(v === undefined || v === null ? '' : render === 'FORMATTED_VALUE' ? String(v) : v);
      }
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      out.push(cells);
    }
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out;
  }
  function writeCells(tab, row, startCol, values) {
    while (tab.rows.length <= row) tab.rows.push([]);
    values.forEach((v, i) => { tab.rows[row][startCol + i] = v === '' || v === undefined ? undefined : v; });
  }
  const guard = (what, spreadsheetId) => {
    if (!windowOpen()) throw new Error(`Saving to Google Sheets is turned off on the test site. (${what})`);
    log.writes.push({ what, spreadsheetId });
  };
  const rowsOf = (tab) => tab.rows.length;

  const client = { spreadsheets: {
    async get({ spreadsheetId, ranges }) {
      const book = books.get(spreadsheetId);
      if (!book) throw new Error(`fake sheets: unknown spreadsheet ${spreadsheetId}`);
      const sheets = book.tabs.map((t) => ({ properties: { sheetId: t.sheetId, title: t.title, gridProperties: { rowCount: Math.max(t.rowCount, rowsOf(t)), columnCount: t.columnCount } } }));
      if (ranges) {
        // native cell data for the requested rows (userEnteredValue only)
        return { data: { sheets: book.tabs.map((t) => ({ properties: { sheetId: t.sheetId }, data: ranges.map((a1) => {
          let r; try { r = parseRange(book, a1); } catch { return null; }
          if (r.tab !== t) return null;
          const cell = (v) => v === undefined || v === '' ? {} : { userEnteredValue: v && typeof v === 'object' ? { formulaValue: v.f } : typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } };
          return { startRow: r.r0, rowData: Array.from({ length: r.r1 - r.r0 + 1 }, (_, i) => ({ values: Array.from({ length: r.c1 - r.c0 + 1 }, (_, j) => cell(t.rows[r.r0 + i]?.[r.c0 + j])) })) };
        }).filter(Boolean) })) } };
      }
      return { data: { sheets } };
    },
    async batchUpdate({ spreadsheetId, requestBody }) {
      guard('spreadsheets.batchUpdate', spreadsheetId);
      const book = books.get(spreadsheetId);
      for (const req of requestBody.requests) {
        if (req.appendDimension) { const t = book.tabs.find((x) => x.sheetId === req.appendDimension.sheetId); if (req.appendDimension.dimension === 'ROWS') t.rowCount += req.appendDimension.length; else t.columnCount += req.appendDimension.length; }
        else if (req.updateCells) {
          const { range, rows } = req.updateCells; const t = book.tabs.find((x) => x.sheetId === range.sheetId);
          rows.forEach((row, i) => writeCells(t, range.startRowIndex + i, range.startColumnIndex, row.values.map((c) => c.userEnteredValue?.numberValue ?? c.userEnteredValue?.stringValue ?? '')));
        } else if (req.copyPaste) {
          const { source, destination } = req.copyPaste; const t = book.tabs.find((x) => x.sheetId === source.sheetId);
          for (let c = 0; c < source.endColumnIndex - source.startColumnIndex; c++) {
            const v = t.rows[source.startRowIndex]?.[source.startColumnIndex + c];
            if (req.copyPaste.pasteType === 'PASTE_NORMAL') writeCells(t, destination.startRowIndex, destination.startColumnIndex + c, [v === undefined ? '' : v]);
          }
        }
        // setDataValidation, repeatCell, updateDimensionProperties, deleteDimension: formatting or structure the tests do not inspect
        else if (req.deleteDimension) { const { range } = req.deleteDimension; const t = book.tabs.find((x) => x.sheetId === range.sheetId); t.rows.splice(range.startIndex, range.endIndex - range.startIndex); }
      }
      return { data: {} };
    },
    values: {
      async get({ spreadsheetId, range, valueRenderOption }) { return { data: { values: read(spreadsheetId, range, valueRenderOption) } }; },
      async batchGet({ spreadsheetId, ranges, valueRenderOption }) { return { data: { valueRanges: ranges.map((a1) => ({ range: a1, values: read(spreadsheetId, a1, valueRenderOption) })) } }; },
      async update({ spreadsheetId, range, requestBody }) {
        guard('values.update', spreadsheetId);
        const r = parseRange(books.get(spreadsheetId), range);
        requestBody.values.forEach((row, i) => writeCells(r.tab, r.r0 + i, r.c0, row));
        return { data: {} };
      },
      async batchUpdate({ spreadsheetId, requestBody }) {
        guard('values.batchUpdate', spreadsheetId);
        for (const d of requestBody.data) { const r = parseRange(books.get(spreadsheetId), d.range); d.values.forEach((row, i) => writeCells(r.tab, r.r0 + i, r.c0, row)); }
        return { data: {} };
      },
      async append({ spreadsheetId, range, requestBody }) {
        guard('values.append', spreadsheetId);
        const m = /^(?:'((?:[^']|'')+)'|([^!']+))!/.exec(range); const title = (m[1] ?? m[2]).replace(/''/g, "'");
        const tab = books.get(spreadsheetId).tabs.find((t) => t.title === title);
        let last = tab.rows.length; while (last > 0 && !tab.rows[last - 1]?.some((v) => v !== undefined)) last--;
        requestBody.values.forEach((row, i) => writeCells(tab, last + i, 0, row));
        return { data: { updates: { updatedRange: `${range.split('!')[0]}!A${last + 1}` } } };
      },
    },
  } };

  return {
    client,
    log,
    addBook(spreadsheetId, tabs) { books.set(spreadsheetId, { tabs: tabs.map((t) => ({ rowCount: t.rows.length, columnCount: 40, ...t, rows: t.rows.map((r) => [...r]) })) }); },
    tab(spreadsheetId, title) { return books.get(spreadsheetId).tabs.find((t) => t.title === title); },
    cell(spreadsheetId, title, row, colIndex) { return books.get(spreadsheetId).tabs.find((t) => t.title === title).rows[row - 1]?.[colIndex]; },
    writeCount: () => log.writes.length,
    resetLog() { log.writes.length = 0; },
  };
}
module.exports = { createFakeSheetsClient };

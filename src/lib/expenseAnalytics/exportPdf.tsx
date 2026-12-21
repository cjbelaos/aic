import React from "react";
import path from "node:path";
import { Document, Page, Text, View, Image, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import type { Cell, ExportTable } from "@/lib/expenseAnalytics/exportTables";
import type { ExportMeta } from "@/lib/expenseAnalytics/exportXlsx";

const styles = StyleSheet.create({
  page: { padding: 28, paddingBottom: 44, fontSize: 8, fontFamily: "Helvetica" },
  header: { borderTopWidth: 3, borderBottomWidth: 1, borderColor: "#00a2e8", padding: 8, marginBottom: 8, flexDirection: "row", alignItems: "center" },
  logo: { width: 44, height: 34, objectFit: "contain", marginRight: 10 },
  company: { fontSize: 13, fontFamily: "Helvetica-Bold" },
  meta: { fontSize: 7, color: "#333", marginBottom: 2 },
  heading: { fontSize: 11, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  note: { fontSize: 7, color: "#444", marginBottom: 2 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderLeftWidth: 0.5, borderColor: "#444" },
  cell: { padding: 3, borderRightWidth: 0.5, borderColor: "#444", fontSize: 7 },
  head: { backgroundColor: "#eeeeee", borderTopWidth: 0.5, fontFamily: "Helvetica-Bold" },
  bold: { fontFamily: "Helvetica-Bold" },
  footer: { position: "absolute", bottom: 16, left: 28, right: 28, textAlign: "center", fontSize: 7, color: "#555" },
  barRow: { flexDirection: "row", alignItems: "center", marginBottom: 2 },
  barLabel: { width: 60, fontSize: 7 },
});

const pesoText = (centavos: number) => `PHP ${(centavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function show(type: string, value: Cell): string {
  if (value === null) return "N/A";
  if (typeof value === "number") return type === "peso" ? pesoText(value) : type === "pct" ? `${value}%` : String(value);
  return value;
}

function Row({ table, values, kind }: { table: ExportTable; values: Cell[]; kind?: "head" | "total" }) {
  const total = table.columns.reduce((a, c) => a + c.width, 0);
  return (
    <View style={[styles.row, kind === "head" ? styles.head : kind === "total" ? styles.bold : {}]} wrap={false}>
      {table.columns.map((c, i) => (
        <Text key={i} style={[styles.cell, { width: `${(c.width / total) * 100}%`, textAlign: c.type === "text" ? "left" : "right" }]}>
          {kind === "head" ? c.header : show(c.type, values[i] ?? "")}
        </Text>
      ))}
    </View>
  );
}

export async function renderPdf(tables: ExportTable[], meta: ExportMeta): Promise<Buffer> {
  const logo = path.join(process.cwd(), "public", "logo.png");
  const max = Math.max(1, ...(meta.trend ?? []).map((t) => t.centavos));
  return renderToBuffer(
    <Document title={meta.title}>
      {tables.map((table, index) => (
        <Page key={table.id} size="A4" orientation="landscape" style={styles.page}>
          <View style={styles.header} fixed>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            <Image src={logo} style={styles.logo} />
            <View>
              <Text style={styles.company}>{meta.title}</Text>
              <Text style={styles.meta}>Generated {meta.generatedAt} · Amounts in PHP</Text>
            </View>
          </View>
          <Text style={styles.heading}>{table.sheet}</Text>
          {meta.filterLines.map((line, i) => <Text key={i} style={styles.meta}>{line}</Text>)}
          {table.notes.map((line, i) => <Text key={`n${i}`} style={styles.note}>{line}</Text>)}
          {index === 0 && meta.trend && meta.trend.length > 0 && (
            <View style={{ marginVertical: 6 }}>
              {meta.trend.map((t) => (
                <View key={t.label} style={styles.barRow}>
                  <Text style={styles.barLabel}>{t.label}</Text>
                  <View style={{ height: 8, width: `${Math.max(1, (t.centavos / max) * 60)}%`, backgroundColor: "#2563eb" }} />
                  <Text style={{ fontSize: 7, marginLeft: 4 }}>{pesoText(t.centavos)}</Text>
                </View>
              ))}
            </View>
          )}
          <View fixed style={{ marginTop: 6 }}><Row table={table} values={[]} kind="head" /></View>
          {table.rows.map((r, i) => <Row key={i} table={table} values={r} />)}
          {table.totals && <Row table={table} values={table.totals} kind="total" />}
          <Text style={styles.footer} fixed render={({ pageNumber, totalPages }) => `${table.sheet} · Page ${pageNumber} of ${totalPages}`} />
        </Page>
      ))}
    </Document>,
  );
}

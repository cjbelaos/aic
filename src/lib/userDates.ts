const UTC_WITHOUT_ZONE = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2}(?::\d{2})?)$/;

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  dateStyle: "medium",
  timeStyle: "short",
});

/** The Users sheet stores Created_At and Last_Login in UTC without a zone. */
export function formatUserTimestamp(value: string): string {
  if (!value) return "—";
  const match = value.match(UTC_WITHOUT_ZONE);
  const date = new Date(match ? `${match[1]}T${match[2].padStart(2, "0")}:${match[3]}Z` : value);
  return Number.isNaN(date.getTime()) ? value : formatter.format(date);
}

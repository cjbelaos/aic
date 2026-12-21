/**
 * One status vocabulary for every register: the badge variant in a row and the
 * tint of the status tile above the table both come from here, so a status
 * never changes colour between pages.
 */
export type StatusTone = "default" | "secondary" | "outline" | "destructive" | "success" | "info";

export function statusTone(status: string): StatusTone {
  switch (status.trim().toLowerCase().replace(/[\s_]+/g, " ")) {
    case "created":
    case "partial":
    case "partially paid":
      return "info";
    case "printed":
    case "confirmed":
      return "default";
    case "completed":
    case "approved":
    case "paid":
    case "fully paid":
    case "sent":
    case "fulfilled":
      return "success";
    case "rejected":
    case "deleted":
      return "destructive";
    case "cancelled":
      return "secondary";
    case "void":
    case "pending":
    case "pending approval":
    case "unpaid":
    case "unfulfilled":
      return "outline";
    default:
      return "secondary";
  }
}

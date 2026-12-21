import type { Metadata } from "next";
import { SharedView } from "@/components/expense-analytics/shared-view";

// The token is in this URL: never index it and never send it as a referrer.
export const metadata: Metadata = {
  title: "Shared report",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedView token={token} />;
}

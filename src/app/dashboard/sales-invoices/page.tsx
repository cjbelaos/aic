import { redirect } from "next/navigation";
import { getSession, isAdminUser, isViewOnlyUser } from "@/lib/auth/session";
import ServiceInvoicesClient from "../service-invoices/service-invoices-client";

export default async function Page() {
  const session = await getSession();
  if (!session) redirect("/");
  return <ServiceInvoicesClient invoiceKind="sales" isAdmin={isAdminUser(session)} viewOnly={isViewOnlyUser(session)} />;
}

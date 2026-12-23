import axios from "axios";
import {
  CreateServiceInvoicePayload,
  ServiceInvoiceResponse,
  ServiceInvoiceSummary,
} from "@/types/serviceInvoice";
import type { UpdateServiceInvoicePayload } from "@/lib/serviceInvoiceSheets";
import type { WithholdingHint } from "@/lib/serviceInvoiceTracker/withholding";

export function createInvoiceService(kind: "service" | "sales") {
const API_BASE_URL = `/api/${kind}-invoices`;

const serviceInvoiceService = {
  updateCategory: async (invoiceNo: string, manualCategories: string[]): Promise<void> => {
    try {
      await axios.patch(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}`, { manualCategories, requestId: crypto.randomUUID() });
    } catch (error) {
      if (axios.isAxiosError<{ error?: string }>(error) && error.response?.data.error) throw new Error(error.response.data.error);
      throw error;
    }
  },
  updatePayment: async (invoiceNo: string, paymentStatus: string): Promise<void> => {
    await axios.patch(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}`, { paymentStatus, requestId: crypto.randomUUID() });
  },
  /** Service Invoices only. Gives up after 20 seconds so a slow tracker never holds up an invoice. */
  getWithholdingHints: async (): Promise<Record<string, WithholdingHint>> =>
    (await axios.get<Record<string, WithholdingHint>>(`${API_BASE_URL}/withholding-hints`, { timeout: 20_000 })).data,
  getAll: async (): Promise<ServiceInvoiceSummary[]> => {
    try {
      const response = await axios.get<ServiceInvoiceSummary[]>(API_BASE_URL);
      return Array.isArray(response.data) ? response.data : [];
    } catch (error) {
      console.error(
        "Failed to fetch service invoices in service layer:",
        error,
      );
      throw error;
    }
  },

  createAndPopulateSheet: async (
    payload: CreateServiceInvoicePayload,
  ): Promise<ServiceInvoiceResponse> => {
    try {
      const response = await axios.post<ServiceInvoiceResponse>(
        API_BASE_URL,
        { ...payload, requestId: crypto.randomUUID() },
      );
      return response.data;
    } catch (error) {
      console.error(
        "Failed to create service invoice in service layer:",
        error,
      );
      throw error;
    }
  },

  update: async (
    invoiceNo: string,
    payload: UpdateServiceInvoicePayload,
  ): Promise<ServiceInvoiceSummary> => {
    try {
      const response = await axios.put<ServiceInvoiceSummary>(
        `${API_BASE_URL}/${encodeURIComponent(invoiceNo)}`,
        { ...payload, requestId: crypto.randomUUID() },
      );
      return response.data;
    } catch (error) {
      console.error("Failed to update service invoice:", error);
      throw error;
    }
  },

  cancelAndCreateCorrectedCopy: async (invoiceNo: string, reason: string): Promise<string> => {
    const response = await axios.post<{ replacementInvoiceNo: string }>(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}/corrected-copy`, { reason, requestId: crypto.randomUUID() });
    return response.data.replacementInvoiceNo;
  },

  completeServiceManually: async (invoiceNo: string, payload: { completionDate: string; technicianUserId: string; notes: string }): Promise<void> => {
    await axios.post(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}/manual-completion`, { ...payload, requestId: crypto.randomUUID() });
  },

  reverseManualServiceCompletion: async (invoiceNo: string, payload: { reversalDate: string; notes: string }): Promise<void> => {
    await axios.delete(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}/manual-completion`, { data: { ...payload, requestId: crypto.randomUUID() } });
  },

  getPreview: async (invoiceNo: string): Promise<ServiceInvoiceResponse> => {
    try {
      const response = await axios.get<ServiceInvoiceResponse>(
        `${API_BASE_URL}/${encodeURIComponent(invoiceNo)}`,
      );
      return response.data;
    } catch (error) {
      console.error("Failed to fetch service invoice preview:", error);
      throw error;
    }
  },

  delete: async (invoiceNo: string): Promise<void> => {
    try {
      await axios.delete(`${API_BASE_URL}/${encodeURIComponent(invoiceNo)}`);
    } catch (error) {
      console.error("Failed to delete service invoice:", error);
      throw error;
    }
  },

  savePdfToDrive: async (
    invoiceNo: string,
    companyName: string,
    date: string,
  ): Promise<{ fileLink: string; fileName: string; trackerAssignmentWarning?: string }> => {
    try {
      const response = await axios.post(`${API_BASE_URL}/save-pdf`, {
        invoiceNo,
        companyName,
        date,
      });
      return response.data;
    } catch (error) {
      console.error("Failed to save Service Invoice PDF to Drive:", error);
      throw error;
    }
  },

  /**
   * Uploads a scanned Service Invoice (image or PDF) for a specific invoice
   * number. The file is stored in Google Drive and its link is persisted in
   * the ServiceInvoices sheet (column J).
   */
  uploadScanned: async (
    invoiceNo: string,
    file: File,
  ): Promise<{ fileLink: string; fileName: string; trackerWarning?: string; statusWarning?: string }> => {
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("invoiceNo", invoiceNo);
      const response = await axios.post(
        `${API_BASE_URL}/upload-scanned`,
        formData,
        { headers: { "Content-Type": "multipart/form-data" } },
      );
      return response.data;
    } catch (error) {
      console.error("Failed to upload scanned Service Invoice:", error);
      throw error;
    }
  },

  /**
   * TEST ONLY: Duplicates items to fill all 19 rows for testing PDF layout.
   * This method is for development/testing purposes only and should be removed in production.
   */
  testDuplicateItems: async (
    invoiceNo: string,
  ): Promise<{ pdfBase64: string; printUrl: string }> => {
    try {
      const response = await axios.post<{
        success: boolean;
        invoiceNo: string;
        pdfBase64: string;
        printUrl: string;
      }>(`${API_BASE_URL}/test-duplicate-items`, { invoiceNo });
      return {
        pdfBase64: response.data.pdfBase64 || "",
        printUrl: response.data.printUrl || "",
      };
    } catch (error) {
      console.error("Failed to test duplicate items:", error);
      throw error;
    }
  },
};

return serviceInvoiceService;
}
export default createInvoiceService("service");

import axios from "axios";
import type { Liquidation, LiquidationFull, ReceiptItemInput, ReferenceEdit } from "@/types/liquidation";

const api = axios.create({
  baseURL: "/api",
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

// Surface the server's actual error message instead of a generic
// "Request failed with status code 400". The /api/liquidations route wraps
// ALL handler errors (including Google Sheets API errors) in a 400 with an
// `error` field, so we must surface it to diagnose real write failures.
api.interceptors.response.use(
  (res) => res,
  (error) => {
    const serverMessage =
      (typeof error?.response?.data?.error === "string" &&
        error.response.data.error) ||
      error?.message ||
      "Request failed.";
    return Promise.reject(new Error(serverMessage));
  },
);

export interface CreateLiquidationResponse {
  success: boolean;
  liquidationId: string;
  controlNo: string;
  totalAmount: number;
  itemCount: number;
}

export interface UploadReceiptResponse {
  success: boolean;
  fileId: string;
  receiptImageUrl: string;
  proxyUrl: string;
  fileName: string;
}

/**
 * Downsizes and compresses an image file client-side before upload.
 * Phone cameras produce 5–15 MB photos that can exceed upload limits;
 * receipts are readable at ~1280px and JPEG quality 0.7.
 */
async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;

  // Skip compression for already-small files.
  if (file.size <= 1.5 * 1024 * 1024) return file;

  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error("Failed to read image."));
      reader.readAsDataURL(file);
    });

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Failed to load image."));
      image.src = dataUrl;
    });

    const MAX_DIMENSION = 1280;
    let { width, height } = img;
    if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
      const scale = MAX_DIMENSION / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.7),
    );
    if (!blob) return file;

    // Keep the original filename but with a .jpg extension (canvas output).
    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg" });
  } catch {
    // On any compression failure, upload the original file unchanged.
    return file;
  }
}

export const liquidationService = {
  async recordReturn(liquidationId: string, returnDate: string, file?: File) {
    const form = new FormData();
    form.append("liquidationId", liquidationId);
    form.append("returnDate", returnDate);
    if (file) form.append("file", await compressImage(file));
    const response = await api.post<{ success: boolean; liquidation: Liquidation }>(
      "/liquidations/returns", form, { headers: { "Content-Type": "multipart/form-data" } },
    );
    return response.data.liquidation;
  },
  /**
   * Creates a new liquidation batch. UserId is captured server-side.
   * controlNo links the liquidation to the technician's FTI request.
   * totalAmountRequested is the manual amount for "Other" liquidations
   * (ignored when a ControlNo exists — the FTI TotalAmount is used instead).
   */
  async createDraft(controlNo: string, totalAmountRequested?: number) {
    return (
      await api.post("/liquidations", {
        action: "create",
        controlNo,
        totalAmountRequested,
      })
    ).data;
  },
  /**
   * Updates the TotalAmountRequested (manual amount for "Other" liquidations
   * without an FTI ControlNo).
   */
  async updateRequestedAmount(
    liquidationId: string,
    totalAmountRequested: number,
  ) {
    return (
      await api.post("/liquidations", {
        action: "update",
        liquidationId,
        totalAmountRequested,
      })
    ).data;
  },
  async addItem(liquidationId: string, items: ReceiptItemInput[]) {
    return (
      await api.post("/liquidations", {
        action: "add-item",
        liquidationId,
        items,
      })
    ).data;
  },
  async replace(liquidationId: string, items: ReceiptItemInput[]) {
    return (
      await api.post("/liquidations", {
        action: "replace",
        liquidationId,
        items,
      })
    ).data;
  },
  async editReferences(liquidationId: string, edits: ReferenceEdit[]) {
    return (
      await api.post("/liquidations", {
        action: "edit-references",
        liquidationId,
        edits,
      })
    ).data;
  },
  async confirmNonVat(liquidationId: string, receiptItemId: string) {
    return (
      await api.post<{ success: boolean; confirmedBy: string; confirmedAt: string }>(
        "/liquidations", { action: "confirm-non-vat", liquidationId, receiptItemId },
      )
    ).data;
  },
  async sendBackNonVat(liquidationId: string, receiptItemId: string, comment: string) {
    return (
      await api.post("/liquidations", { action: "send-back-non-vat", liquidationId, receiptItemId, comment })
    ).data;
  },
  async submit(liquidationId: string) {
    return (
      await api.post("/liquidations", { action: "submit", liquidationId })
    ).data;
  },
  /** The owner reopens their own auto-approved liquidation to edit it. */
  async reopenSelfApproved(liquidationId: string) {
    return (
      await api.post("/liquidations", { action: "reopen-self-approved", liquidationId })
    ).data;
  },
  async withdraw(liquidationId: string, force: boolean = false) {
    return (
      await api.post('/liquidations', { action: 'withdraw', liquidationId, force })
    ).data;
  },


  async approve(
    liquidationId: string,
    action: "approve" | "request_change" | "reject",
    comment?: string,
  ) {
    return (
      await api.post("/liquidations", {
        action: "approve",
        liquidationId,
        approval: { action, comment },
      })
    ).data;
  },

  /**
   * Lists the current user's liquidations with their receipt items.
   */
  async getMyLiquidations(): Promise<LiquidationFull[]> {
    const res = await api.get<{
      success: boolean;
      liquidations: LiquidationFull[];
    }>("/liquidations");
    return res.data.liquidations;
  },

  /**
   * Returns ALL liquidations across all departments (admin only).
   * Requires userRoleId === 1 on the server.
   */
  async getAllLiquidations(): Promise<LiquidationFull[]> {
    const res = await api.get<{
      success: boolean;
      liquidations: LiquidationFull[];
    }>("/liquidations", { params: { all: "true" } });
    return res.data.liquidations;
  },

  /**
   * Returns all SUBMITTED liquidations (BOD view).
   * Requires departmentId === 4 on the server.
   */
  async getBodLiquidations(): Promise<LiquidationFull[]> {
    const res = await api.get<{
      success: boolean;
      liquidations: LiquidationFull[];
    }>("/liquidations", { params: { bod: "true" } });
    return res.data.liquidations;
  },

  /**
   * Returns the current user's liquidation (with receipt items) for an FTI
   * ControlNo. Used to restore existing receipts when a ControlNo that
   * already has a SAVED/SUBMITTED/… liquidation is re-selected.
   */
  async getByControlNo(controlNo: string): Promise<LiquidationFull | null> {
    const res = await api.get<{
      success: boolean;
      liquidations: LiquidationFull[];
    }>("/liquidations", {
      params: { controlNo },
    });
    return res.data.liquidations[0] || null;
  },

  /**
   * Returns the current user's "Other" liquidations (no FTI ControlNo),
   * with their receipt items, so an existing no-FTI draft can be reopened
   * and further edited.
   */
  async getOtherLiquidations(): Promise<LiquidationFull[]> {
    const mine = await this.getMyLiquidations();
    return mine.filter((l) => !l.controlNo);
  },

  /**
   * Updates the ControlNo (FTI linkage) on an existing liquidation. Allows
   * the user to fix a mistake where they created a liquidation with the
   * wrong FTI linkage (e.g. "Other" when it should be FTI-linked, or vice
   * versa). Only SAVED or REQUESTED_FOR_CHANGE liquidations can be updated.
   * Pass an empty string for newControlNo to switch to "Other" (no FTI).
   */
  async updateControlNo(liquidationId: string, newControlNo: string) {
    return (
      await api.post("/liquidations", {
        action: "update-controlno",
        liquidationId,
        controlNo: newControlNo,
      })
    ).data;
  },

  /**
   * Deletes a liquidation (parent + receipt items). Only the original owner
   * can delete their own SAVED or REQUESTED_FOR_CHANGE liquidation.
   */
  async deleteLiquidation(liquidationId: string) {
    return (
      await api.post("/liquidations", {
        action: "delete",
        liquidationId,
      })
    ).data;
  },

  /**
   * Uploads a single receipt file (image/PDF) and returns its public URL.
   * Images above 1.5 MB are compressed client-side to avoid hitting
   * request-body/upload size limits, which is the most common failure for
   * phone-camera photos.
   */
  async uploadReceipt(file: File): Promise<UploadReceiptResponse> {
    const formData = new FormData();
    formData.append("file", await compressImage(file));
    try {
      const res = await api.post<UploadReceiptResponse>(
        "/liquidations/upload",
        formData,
        {
          headers: { "Content-Type": "multipart/form-data" },
        },
      );
      return res.data;
    } catch (error) {
      // Surface the real error message returned by the API route.
      if (axios.isAxiosError(error)) {
        const serverMessage = error.response?.data?.error;
        throw new Error(serverMessage || error.message);
      }
      throw error;
    }
  },

  /**
   * Deletes a single uploaded receipt file from Google Drive. Used to roll
   * back a file when the corresponding Google Sheet write failed, so the
   * photo upload and the sheet record succeed or fail together.
   */
  async deleteReceipt(fileId: string) {
    if (!fileId) return;
    await api.delete("/liquidations/upload", {
      params: { fileId },
    });
  },
};

import axios from "axios";
import type { RenamePlan, RenameResult } from "@/lib/productRename/types";

const productRenameService = {
  preview: async (text: string, confirmStock: string[]): Promise<RenamePlan> =>
    (await axios.post<RenamePlan>("/api/products/rename-preview", { text, confirmStock })).data,
  apply: async (text: string, confirmStock: string[]): Promise<RenameResult> =>
    (await axios.post<RenameResult>("/api/products/rename", { text, confirmStock, requestId: crypto.randomUUID() })).data,
};

export default productRenameService;

"use client";

import { useState } from "react";
import { Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FTI_RETURN_COMMENT_MAX, getReturnApprovedBlockReason } from "@/types/fti";

interface ReturnApprovedFTIDialogProps {
  open: boolean;
  controlNo: string;
  requesterName: string;
  onConfirm: (comment: string) => void | Promise<void>;
  onClose: () => void;
}

/**
 * Confirms sending an approved FTI back to its requester. The comment is
 * required so the requester knows what to change.
 */
export function ReturnApprovedFTIDialog({
  open,
  controlNo,
  requesterName,
  onConfirm,
  onClose,
}: ReturnApprovedFTIDialogProps) {
  const [comment, setComment] = useState("");
  const [loading, setLoading] = useState(false);
  const commentError = getReturnApprovedBlockReason({ status: "APPROVED", hasLiquidation: false, comment });

  const close = () => {
    setComment("");
    onClose();
  };

  const confirm = async () => {
    if (commentError) return;
    setLoading(true);
    try {
      await onConfirm(comment.trim());
      close();
    } catch {
      // The caller shows the error; keep the dialog open with the comment.
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !value && !loading && close()}>
      <DialogContent className="w-[95vw] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Return to Requester?</DialogTitle>
          <DialogDescription>
            {controlNo} goes back to {requesterName || "the requester"} as Requested for Change. Your approval and
            signature are removed, and they can edit it and submit it for approval again.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="fti-return-comment" className="text-xs font-medium">
            Comment for the requester <span className="text-destructive">*</span>
          </Label>
          <Textarea
            id="fti-return-comment"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="What should they change?"
            maxLength={FTI_RETURN_COMMENT_MAX}
            disabled={loading}
            rows={3}
          />
        </div>
        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
          <Button variant="outline" onClick={close} disabled={loading}>Cancel</Button>
          <Button
            className="bg-amber-600 text-white hover:bg-amber-700"
            onClick={confirm}
            disabled={loading || !!commentError}
          >
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}
            Return to Requester
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

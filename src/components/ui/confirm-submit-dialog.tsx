"use client";

import { useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

interface ConfirmSubmitDialogProps {
  open: boolean;
  title: string;
  description: string;
  /** Key facts the user should verify before the record is locked. */
  summary?: { label: string; value: string }[];
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/**
 * Guards irreversible submissions against accidental clicks: states the
 * consequence, shows what is being submitted, and defaults focus to Cancel.
 */
export function ConfirmSubmitDialog({
  open,
  title,
  description,
  summary = [],
  confirmLabel,
  onConfirm,
  onClose,
}: ConfirmSubmitDialogProps) {
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setError(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(
        !msg
          ? "Something went wrong. Please try again."
          : /network error|failed to fetch/i.test(msg)
            ? "Could not reach the server. Check your connection and try again."
            : msg,
      );
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !loading) close();
      }}
    >
      <DialogContent
        className="sm:max-w-sm"
        onKeyDown={(e) => {
          // Accelerator for keyboard users: Ctrl/Cmd+Enter confirms, plain
          // Enter on the default-focused Cancel still cancels safely.
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void handleConfirm();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {summary.length > 0 && (
          <dl className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm">
            {summary.map((row) => (
              <div key={row.label} className="flex justify-between gap-3">
                <dt className="shrink-0 whitespace-nowrap text-muted-foreground">{row.label}</dt>
                <dd className="min-w-0 break-all text-right font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <span className="font-medium">Not submitted.</span> {error}
          </p>
        )}
        <p className="hidden text-xs text-muted-foreground sm:block">
          Keyboard: Ctrl+Enter to submit, Esc to cancel.
        </p>
        {/* flex-col (not the default col-reverse) puts Cancel above Confirm on phone */}
        <DialogFooter className="flex-col">
          <Button variant="outline" onClick={close} disabled={loading} autoFocus>
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={loading}>
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Send className="mr-2 h-4 w-4" />
            )}
            {error && !loading ? "Try again" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

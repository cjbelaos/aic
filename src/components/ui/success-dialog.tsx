"use client";

import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Centered "Congratulations" confirmation shown after a successful submit, as in the reference design. */
export function SuccessDialog({ open, onOpenChange, title = "Congratulations", message, actionLabel = "Ok", secondaryLabel, onSecondary }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  message: string;
  actionLabel?: string;
  /** Optional second action, shown beside Ok, e.g. "Show in list". */
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent showCloseButton={false} className="max-w-xs items-center gap-3 text-center sm:max-w-xs">
      <span aria-hidden className="mx-auto grid size-12 place-items-center rounded-full bg-tint-green text-success"><CheckCircle2 className="size-7" /></span>
      <DialogTitle className="text-center">{title}</DialogTitle>
      <DialogDescription className="text-center">{message}</DialogDescription>
      <div className="mx-auto flex flex-wrap justify-center gap-2">
        {secondaryLabel && onSecondary && <Button variant="outline" onClick={() => { onSecondary(); onOpenChange(false); }}>{secondaryLabel}</Button>}
        <Button className="min-w-20" onClick={() => onOpenChange(false)}>{actionLabel}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

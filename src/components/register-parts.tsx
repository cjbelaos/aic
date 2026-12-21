"use client";

import type { ComponentProps, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t pt-5 first:border-t-0 first:pt-0">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Field-level error. The data attribute lets a failed save scroll to the first one. */
export function FieldError({ id, message }: { id?: string; message?: string }) {
  if (!message) return null;
  return <p id={id} data-form-error className="text-sm text-destructive">{message}</p>;
}

export function LoadFailure({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
      Could not load {what}.
      <Button type="button" variant="outline" size="sm" className="h-7" onClick={onRetry}>Retry</Button>
    </p>
  );
}

/** A status badge whose explanation opens on click, tap or keyboard. */
export function ExplainedBadge({ label, variant = "outline", className, children }: {
  label: ReactNode;
  variant?: ComponentProps<typeof Badge>["variant"];
  className?: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex min-h-8 md:min-h-6 cursor-pointer items-center rounded-md hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Badge variant={variant} className={className}>{label}</Badge>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 space-y-2 whitespace-normal text-sm">{children}</PopoverContent>
    </Popover>
  );
}

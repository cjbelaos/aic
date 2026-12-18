"use client";

import { useState } from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

/** Profile picture, or the first letter of the name on the brand colour when there is none. */
export function UserAvatar({
  name,
  avatar,
  size = 28,
  className,
  alt = "",
}: {
  name: string;
  avatar?: string | null;
  size?: number;
  className?: string;
  /** Empty when the name sits beside it; describe the picture when it stands alone. */
  alt?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (avatar && failed !== avatar) {
    return (
      <Image
        src={`/api/images/drive/${avatar}`}
        alt={alt}
        onError={() => setFailed(avatar)}
        width={size * 2}
        height={size * 2}
        unoptimized
        style={{ width: size, height: size }}
        className={cn("shrink-0 rounded-full object-cover", className)}
      />
    );
  }
  return (
    <span
      style={style}
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground uppercase", className)}
    >
      {name.trim().charAt(0) || "U"}
    </span>
  );
}

import Image from "next/image";

type LogoLoaderProps = {
  label?: string;
  size?: number;
};

/**
 * Shared progress indicator for indeterminate loads. The logo drop fills with clean water
 * (reverse-osmosis idea); the animation lives in globals.css (.logo-loader-*).
 */
export function LogoLoader({ label = "Loading…", size = 56 }: LogoLoaderProps) {
  const logo = (cls: string) => (
    <Image src="/logo-loader.png" alt="" width={size} height={size} priority className={`absolute inset-0 size-full object-contain ${cls}`} />
  );

  return (
    <div role="status" aria-live="polite" className="logo-loader inline-flex flex-col items-center gap-2">
      <div className="relative" style={{ width: size, height: size, ["--s" as string]: size }} aria-hidden="true">
        {logo("logo-loader-base")}
        {logo("logo-loader-fill")}
        <div className="logo-loader-fx">
          {(size >= 32 ? [38, 50, 44] : []).map((left, i) => (
            <span key={i} className="logo-loader-bubble" style={{ left: `${left}%`, animationDelay: `${i * 0.45}s` }} />
          ))}
        </div>
      </div>
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

export function PageLoader({ label = "Loading…" }: Pick<LogoLoaderProps, "label">) {
  return (
    <div className="flex min-h-[50vh] w-full items-center justify-center px-3 py-6">
      <LogoLoader label={label} />
    </div>
  );
}

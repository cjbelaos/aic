"use client";

import {
  useState,
  type FormEvent,
  type KeyboardEvent,
  useTransition,
} from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowBigUp,
  ArrowRight,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  ScanLine,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import authService from "@/lib/services/auth.service";
import { GoogleTokenPanel } from "@/components/auth/google-token-panel";

/** Company name shown on the photo panel, phone banner and footer. */
const COMPANY_FULL = "Aerich Innovation Corp.";
const PRODUCT = "AIC";
// Brand colors for the photo scrim live in globals.css under ".login-shell".

interface FieldErrors {
  username?: string;
  password?: string;
}

export function LoginForm() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState("");
  const [capsLock, setCapsLock] = useState(false);

  const trackCapsLock = (e: KeyboardEvent<HTMLInputElement>) =>
    setCapsLock(e.getModifierState("CapsLock"));

  /** Per-field validation — returns true if form is valid */
  const validate = (): boolean => {
    const errors: FieldErrors = {};
    if (!username.trim()) errors.username = "Enter your username.";
    if (!password) errors.password = "Enter your password.";
    else if (password.length < 6)
      errors.password = "Password must be at least 6 characters.";
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setServerError("");

    if (!validate()) return;

    startTransition(async () => {
      try {
        const res = await authService.login({
          username: username.trim(),
          password,
        });

        if (!res.isSuccess) {
          setServerError(
            res.errorMessages?.length
              ? res.errorMessages.join(" ")
              : "Invalid username or password.",
          );
          return;
        }

        // Enrich identity from the authenticated session (/api/auth/me) as a
        // fallback in case the login response omits departmentId/positionId.
        const loginResult = res.result;
        let deptId: number | null = loginResult?.departmentId ?? null;
        let posId: number | null = loginResult?.positionId ?? null;
        let superAdmin = loginResult?.isSuperAdmin === true;
        try {
          const me = await authService.me();
          if (me.isSuccess && me.result) {
            if (deptId == null && me.result.departmentId != null) {
              deptId = me.result.departmentId;
            }
            if (posId == null && me.result.positionId != null) {
              posId = me.result.positionId;
            }
            if (me.result.isSuperAdmin) {
              superAdmin = true;
            }
          }
        } catch {
          // ignore — fall back to whatever the login response provided
        }

        // Save session meta-data to localStorage
        window.localStorage.setItem(
          "auth:user",
          JSON.stringify({
            userId: loginResult?.userId ?? "",
            userName: loginResult?.userName ?? username,
            fullName: loginResult?.fullName ?? "",
            userRoleId: loginResult?.userRoleId ?? 2,
            departmentId: deptId,
            positionId: posId,
            isSuperAdmin: superAdmin,
          }),
        );

        router.replace("/dashboard");
      } catch (err) {
        setServerError(
          err instanceof Error
            ? err.message
            : "Unable to connect to the server.",
        );
      }
    });
  };

  const field =
    "h-12 md:h-12 rounded-xl bg-card px-4 text-base shadow-xs md:text-base " +
    "focus-visible:ring-[3px] focus-visible:ring-ring/60";
  const fieldError =
    "border-destructive/60 hover:border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20";
  const errorText = "text-[oklch(0.5_0.2_27)] dark:text-[oklch(0.8_0.12_22)]";
  const labelClass =
    "text-xs font-medium tracking-wider text-muted-foreground uppercase";
  const passwordHelp =
    [
      fieldErrors.password ? "password-error" : null,
      capsLock ? "password-caps" : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  /** Logo tile + company name, used on the photo panel and the phone banner. */
  const lockup = (
    <div className="flex items-center gap-3">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/95 shadow-lg shadow-black/20">
        <Image src="/logo.png" alt="" width={30} height={30} className="object-contain" />
      </span>
      <span className="text-lg leading-tight font-semibold tracking-tight text-white">
        {PRODUCT}
      </span>
    </div>
  );

  return (
    <div className="login-shell grid min-h-screen bg-background text-foreground lg:grid-cols-[minmax(0,9fr)_minmax(0,11fr)]">
      {/* Photo panel (desktop): the company building, under a scrim from the logo's navy */}
      <aside className="relative hidden overflow-hidden bg-[var(--brand-deep)] lg:block">
        <Image
          src="/login-hero.jpg"
          alt="Aerich Innovation Corp. office building at dusk"
          fill
          priority
          sizes="50vw"
          className="login-photo object-cover object-[50%_28%]"
        />
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-[var(--brand-deep)] from-10% via-[var(--brand-deep)]/70 via-50% to-transparent"
        />
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-[var(--brand-deep)]/70 to-transparent"
        />
        <div className="relative flex h-full flex-col justify-between p-12 xl:p-14">
          <div className="login-rise">{lockup}</div>
          <div className="login-rise-late max-w-xl">
            <p className="text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-white xl:text-[2.75rem]">
              Every document, on record.
            </p>
            <p className="mt-4 max-w-md text-lg text-white/80">
              Delivery receipts, sales orders, service invoices and payments in
              one place.
            </p>
            <div className="mt-10 grid grid-cols-2 gap-8 [@media(max-height:720px)]:hidden">
              <div>
                <span className="flex size-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
                  <FileText className="size-5 text-white" aria-hidden />
                </span>
                <p className="mt-3 font-semibold text-white">Linked records</p>
                <p className="mt-1 text-sm text-white/70">
                  Receipts, orders and invoices stay connected to each other.
                </p>
              </div>
              <div>
                <span className="flex size-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
                  <ScanLine className="size-5 text-white" aria-hidden />
                </span>
                <p className="mt-3 font-semibold text-white">Paper first</p>
                <p className="mt-1 text-sm text-white/70">
                  Payments and scans are recorded against the paper original.
                </p>
              </div>
            </div>
            <p className="mt-12 text-sm text-white/75">
              © {new Date().getFullYear()} {COMPANY_FULL} · Internal use only
            </p>
          </div>
        </div>
      </aside>

      {/* Form side */}
      <main className="flex min-h-screen flex-col lg:min-h-0">
        {/* Photo banner on phones and tablets, where the photo panel is hidden */}
        <div className="relative h-36 shrink-0 overflow-hidden bg-[var(--brand-deep)] lg:hidden">
          <Image
            src="/login-hero.jpg"
            alt=""
            fill
            sizes="100vw"
            className="login-photo object-cover object-[50%_30%]"
          />
          <div
            aria-hidden
            className="absolute inset-0 bg-gradient-to-t from-[var(--brand-deep)] via-[var(--brand-deep)]/55 to-[var(--brand-deep)]/10"
          />
          <div className="relative flex h-full items-end p-5">{lockup}</div>
        </div>

        <div className="flex flex-1 items-center justify-center px-5 py-8 sm:px-8">
          <div className="login-rise-late w-full max-w-[400px]">
            <div className="mb-8">
              <h1 className="text-3xl leading-tight font-semibold tracking-[-0.025em] text-balance">
                Welcome back
              </h1>
              <p className="mt-2 text-base text-muted-foreground">
                Sign in to {PRODUCT} with your username and password.
              </p>
            </div>

            <form className="space-y-5" onSubmit={handleSubmit} noValidate>
              {serverError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3"
                >
                  <AlertCircle className={`mt-0.5 size-4 shrink-0 ${errorText}`} />
                  <p className={`text-sm ${errorText}`}>{serverError}</p>
                </div>
              )}

              {/* Username */}
              <div className="space-y-2">
                <Label htmlFor="username" className={labelClass}>
                  Username
                </Label>
                <Input
                  id="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  disabled={isPending}
                  aria-invalid={!!fieldErrors.username || !!serverError}
                  aria-describedby={
                    fieldErrors.username ? "username-error" : undefined
                  }
                  className={`${field} ${fieldErrors.username ? fieldError : ""}`}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (fieldErrors.username)
                      setFieldErrors((p) => ({ ...p, username: undefined }));
                    setServerError("");
                  }}
                />
                {fieldErrors.username && (
                  <p id="username-error" className={`text-sm ${errorText}`}>
                    {fieldErrors.username}
                  </p>
                )}
              </div>

              {/* Password */}
              <div className="space-y-2">
                <Label htmlFor="password" className={labelClass}>
                  Password
                </Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    disabled={isPending}
                    aria-invalid={!!fieldErrors.password || !!serverError}
                    aria-describedby={passwordHelp}
                    className={`${field} pr-12 ${fieldErrors.password ? fieldError : ""}`}
                    value={password}
                    onKeyDown={trackCapsLock}
                    onKeyUp={trackCapsLock}
                    onBlur={() => setCapsLock(false)}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password)
                        setFieldErrors((p) => ({ ...p, password: undefined }));
                      setServerError("");
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    disabled={isPending}
                    aria-label="Show password"
                    aria-pressed={showPassword}
                    className="absolute top-1/2 right-0.5 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {showPassword ? (
                      <EyeOff className="size-[18px]" />
                    ) : (
                      <Eye className="size-[18px]" />
                    )}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p id="password-error" className={`text-sm ${errorText}`}>
                    {fieldErrors.password}
                  </p>
                )}
                <p
                  id="password-caps"
                  aria-live="polite"
                  className={
                    capsLock
                      ? "flex min-h-5 items-center gap-1.5 text-sm text-warning"
                      : "min-h-5"
                  }
                >
                  {capsLock && (
                    <>
                      <ArrowBigUp className="size-4 shrink-0" />
                      Caps Lock is on.
                    </>
                  )}
                </p>
              </div>

              <Button
                type="submit"
                disabled={isPending}
                className="group/submit mt-2 h-12 md:h-12 w-full gap-2 rounded-xl text-base font-medium shadow-card disabled:opacity-80"
              >
                {isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Signing in…
                  </>
                ) : (
                  <>
                    Sign in
                    <ArrowRight className="size-4 transition-transform duration-200 group-hover/submit:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>

            <p className="mt-6 text-center text-sm text-muted-foreground">
              Locked out or need an account? Contact your administrator.
            </p>

            <GoogleTokenPanel />

            <p className="mt-10 text-center text-xs text-muted-foreground lg:hidden">
              © {new Date().getFullYear()} {COMPANY_FULL} · Internal use only
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}

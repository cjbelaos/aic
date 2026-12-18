"use client";

import { useEffect, useRef, useState } from "react";
import axios from "axios";
import { Eye, EyeOff, Loader2, PenLine, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { UserAvatar } from "@/components/user-avatar";
import { userService } from "@/lib/services/user.service";
import { updateStoredUser } from "@/lib/accountEvents";

interface Account {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  contactNumber: string;
  userRoleId: number;
  signature: string | null;
  avatar: string | null;
  lastLogin: string;
}

const MIN_PASSWORD = 8;
const errorText = "text-[oklch(0.5_0.2_27)] dark:text-[oklch(0.8_0.12_22)]";

function message(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) return (error.response?.data as { error?: string } | undefined)?.error ?? fallback;
  return error instanceof Error ? error.message : fallback;
}

function roleLabel(roleId: number): string {
  return roleId === 1 ? "Admin" : roleId === 3 ? "Accounting (view only)" : "User";
}

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</Label>
      {children}
      {error ? <p id={`${id}-error`} role="alert" className={`text-xs ${errorText}`}>{error}</p> : null}
    </div>
  );
}

export default function AccountPage() {
  const [account, setAccount] = useState<Account | null>(null);
  const [loadError, setLoadError] = useState("");

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    axios
      .get<Account>("/api/account")
      .then(({ data }) => { if (!cancelled) setAccount(data); })
      .catch((error) => { if (!cancelled) setLoadError(message(error, "Could not load your account.")); });
    return () => { cancelled = true; };
  }, [attempt]);

  if (loadError) {
    return (
      <div className="max-w-xl space-y-2 py-6">
        <p className={errorText} role="alert">{loadError}</p>
        <Button variant="outline" onClick={() => { setLoadError(""); setAttempt((n) => n + 1); }}>Try again</Button>
      </div>
    );
  }
  if (!account) {
    return (
      <div className="grid max-w-5xl grid-cols-1 gap-3 lg:grid-cols-2" aria-busy="true">
        <span role="status" className="sr-only">Loading your account…</span>
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="grid max-w-5xl grid-cols-1 items-start gap-3 lg:grid-cols-2">
      <ProfileCard account={account} onChange={(patch) => setAccount({ ...account, ...patch })} />
      <div className="space-y-3">
        <PasswordCard />
        {account.userRoleId !== 3 ? <SignatureCard account={account} onChange={(patch) => setAccount({ ...account, ...patch })} /> : null}
      </div>
    </div>
  );
}

function ProfileCard({ account, onChange }: { account: Account; onChange: (patch: Partial<Account>) => void }) {
  const [fullName, setFullName] = useState(account.fullName);
  const [email, setEmail] = useState(account.email);
  const [contactNumber, setContactNumber] = useState(account.contactNumber);
  const [saving, setSaving] = useState(false);
  const [busyPhoto, setBusyPhoto] = useState(false);
  const [errors, setErrors] = useState<{ fullName?: string; email?: string; contactNumber?: string }>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const dirty = fullName.trim() !== account.fullName || email.trim() !== account.email || contactNumber.trim() !== account.contactNumber;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const next: typeof errors = {};
    if (fullName.trim().length < 2) next.fullName = "Enter your full name.";
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = "Enter a valid email address.";
    if (!/^[0-9+()\-\s]{0,30}$/.test(contactNumber)) next.contactNumber = "Use digits, spaces, + ( ) and - only.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSaving(true);
    try {
      const { data } = await axios.patch<Pick<Account, "fullName" | "email" | "contactNumber">>("/api/account", { fullName, email, contactNumber });
      onChange(data);
      setFullName(data.fullName);
      setEmail(data.email);
      setContactNumber(data.contactNumber);
      updateStoredUser({ fullName: data.fullName });
      toast.success("Profile saved.");
    } catch (error) {
      toast.error(message(error, "Could not save your profile."));
    } finally {
      setSaving(false);
    }
  }

  async function uploadPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return void toast.error("Choose an image file (JPG or PNG).");
    if (file.size > 5 * 1024 * 1024) return void toast.error("Picture must be 5 MB or smaller.");
    setBusyPhoto(true);
    try {
      const body = new FormData();
      body.append("avatar", file);
      const { data } = await axios.post<{ avatar: string }>("/api/account/avatar", body);
      onChange({ avatar: data.avatar });
      updateStoredUser({ avatar: data.avatar });
      toast.success("Profile picture updated.");
    } catch (error) {
      toast.error(message(error, "Could not upload your picture."));
    } finally {
      setBusyPhoto(false);
    }
  }

  async function removePhoto() {
    setBusyPhoto(true);
    try {
      await axios.delete("/api/account/avatar");
      onChange({ avatar: null });
      updateStoredUser({ avatar: null });
      toast.success("Profile picture removed.");
    } catch (error) {
      toast.error(message(error, "Could not remove your picture."));
    } finally {
      setBusyPhoto(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>Your name and contact details as other people see them.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-4">
          <UserAvatar name={account.fullName || account.username} avatar={account.avatar} size={72} alt="Your profile picture" />
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busyPhoto} onClick={() => fileRef.current?.click()}>
                {busyPhoto ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Upload className="size-3.5" aria-hidden="true" />}
                {account.avatar ? "Change picture" : "Upload picture"}
              </Button>
              {account.avatar ? (
                <Button type="button" variant="ghost" size="sm" disabled={busyPhoto} onClick={() => void removePhoto()}>
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Remove
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">Any photo up to 5 MB. It is cropped to a square.</p>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => void uploadPhoto(event)} />
          </div>
        </div>

        <form onSubmit={save} noValidate className="space-y-3">
          <Field id="account-name" label="Full name" error={errors.fullName}>
            <Input id="account-name" value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" aria-invalid={!!errors.fullName} aria-describedby={errors.fullName ? "account-name-error" : undefined} />
          </Field>
          <Field id="account-email" label="Email" error={errors.email}>
            <Input id="account-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" aria-invalid={!!errors.email} aria-describedby={errors.email ? "account-email-error" : undefined} />
          </Field>
          <Field id="account-contact" label="Contact number" error={errors.contactNumber}>
            <Input id="account-contact" type="tel" value={contactNumber} onChange={(e) => setContactNumber(e.target.value)} autoComplete="tel" aria-invalid={!!errors.contactNumber} aria-describedby={errors.contactNumber ? "account-contact-error" : undefined} />
          </Field>
          <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-2.5 text-xs">
            <div><p className="text-muted-foreground">Username</p><p className="font-medium">{account.username}</p></div>
            <div><p className="text-muted-foreground">Role</p><p className="font-medium">{roleLabel(account.userRoleId)}</p></div>
            {account.lastLogin ? <div className="col-span-2"><p className="text-muted-foreground">Last signed in</p><p className="font-medium">{account.lastLogin}</p></div> : null}
            <p className="col-span-2 text-muted-foreground">Username, role and department are set by an administrator.</p>
          </div>
          <div className="flex justify-end gap-2">
            {dirty ? (
              <Button type="button" variant="ghost" onClick={() => { setFullName(account.fullName); setEmail(account.email); setContactNumber(account.contactNumber); setErrors({}); }}>Discard</Button>
            ) : null}
            <Button type="submit" disabled={!dirty || saving}>
              {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              Save changes
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const found: typeof errors = {};
    if (!current) found.current = "Enter your current password.";
    if (next.length < MIN_PASSWORD) found.next = `Use at least ${MIN_PASSWORD} characters.`;
    else if (next === current) found.next = "Choose a password different from the current one.";
    if (confirm !== next) found.confirm = "The two passwords do not match.";
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    try {
      await axios.post("/api/account/password", { currentPassword: current, newPassword: next });
      setCurrent(""); setNext(""); setConfirm("");
      toast.success("Password changed. Use the new one next time you sign in.");
    } catch (error) {
      const text = message(error, "Could not change your password.");
      const field = axios.isAxiosError(error) ? (error.response?.data as { field?: string } | undefined)?.field : undefined;
      if (field === "currentPassword") setErrors({ current: text });
      else if (field === "newPassword") setErrors({ next: text });
      else toast.error(text);
    } finally {
      setSaving(false);
    }
  }

  const toggle = (
    <button
      type="button"
      onClick={() => setShow((value) => !value)}
      aria-pressed={show}
      aria-label="Show passwords"
      className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      {show ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
    </button>
  );
  const type = show ? "text" : "password";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Use at least {MIN_PASSWORD} characters. You stay signed in on this device.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} noValidate className="space-y-3">
          <Field id="pw-current" label="Current password" error={errors.current}>
            <div className="relative">
              <Input id="pw-current" type={type} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" className="pr-8" aria-invalid={!!errors.current} aria-describedby={errors.current ? "pw-current-error" : undefined} />
              {toggle}
            </div>
          </Field>
          <Field id="pw-new" label="New password" error={errors.next}>
            <Input id="pw-new" type={type} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" aria-invalid={!!errors.next} aria-describedby={errors.next ? "pw-new-error" : undefined} />
          </Field>
          <Field id="pw-confirm" label="Confirm new password" error={errors.confirm}>
            <Input id="pw-confirm" type={type} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" aria-invalid={!!errors.confirm} aria-describedby={errors.confirm ? "pw-confirm-error" : undefined} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={saving || !current || !next || !confirm}>
              {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              Change password
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function SignatureCard({ account, onChange }: { account: Account; onChange: (patch: Partial<Account>) => void }) {
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return void toast.error("Choose an image file (PNG with a transparent background works best).");
    setBusy(true);
    try {
      const { fileId } = await userService.uploadSignature(file, account.username);
      onChange({ signature: fileId });
      setVersion((value) => value + 1);
      toast.success("e-Signature updated.");
    } catch (error) {
      toast.error(message(error, "Could not upload your signature."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>e-Signature</CardTitle>
        <CardDescription>Printed on documents you prepare or approve. A PNG with a transparent background looks best.</CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-4">
        <div className="flex h-16 w-40 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-white">
          {account.signature ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={version} src={`/api/images/drive/${account.signature}`} alt="Your current e-Signature" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="px-2 text-center text-xs text-muted-foreground">No signature yet</span>
          )}
        </div>
        <div>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <PenLine className="size-3.5" aria-hidden="true" />}
            {account.signature ? "Replace signature" : "Upload signature"}
          </Button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => void upload(event)} />
        </div>
      </CardContent>
    </Card>
  );
}

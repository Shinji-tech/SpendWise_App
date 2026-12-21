"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import AuthCard from "@/components/AuthCard";
import Button from "@/components/Button";
import Field from "@/components/Field";
import { AuthError, resetPassword } from "@/lib/auth";
import { useShake } from "@/lib/useShake";
import { validateNewPassword } from "@/lib/validators";

export default function ResetPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [shaking, shake] = useShake();

  const passError = validateNewPassword(password);
  const confirmError = confirm !== password ? "Passwords don't match." : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    setTouched(true);
    setFormError(null);
    if (passError || confirmError) return shake();

    setLoading(true);
    try {
      await resetPassword({ token, password });
      setDone(true);
    } catch (err) {
      setFormError(err instanceof AuthError ? err.message : "Something went wrong. Please try again.");
      shake();
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <AuthCard title="Link not valid" subtitle="This reset link is missing or incomplete.">
        <Link href="/forgot-password" className="font-semibold text-brand-700 hover:underline">
          Request a new link
        </Link>
      </AuthCard>
    );
  }

  if (done) {
    return (
      <AuthCard title="Password updated" subtitle="You've been signed out everywhere. Log in with your new password.">
        <Link
          href="/login"
          className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-brand-600 text-sm font-semibold text-white hover:bg-brand-700"
        >
          Go to log in
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" subtitle="At least 8 characters, including a number.">
      <form noValidate onSubmit={onSubmit} className={`space-y-4 ${shaking ? "animate-shake" : ""}`}>
        <Field
          label="New password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (formError) setFormError(null);
          }}
          error={touched ? passError : null}
          disabled={loading}
        />
        <Field
          label="Confirm password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={touched ? confirmError : null}
          disabled={loading}
        />
        {formError && <Alert tone="error">{formError}</Alert>}
        <Button type="submit" loading={loading}>
          {loading ? "Saving…" : "Update password"}
        </Button>
      </form>
    </AuthCard>
  );
}

import nodemailer from "nodemailer";
import { APP_URL } from "./config";

/**
 * Sends email through any SMTP account (Gmail with an app password, Brevo, Resend's SMTP, Mailtrap...).
 *   SMTP_URL   e.g. smtps://you%40gmail.com:app-password@smtp.gmail.com:465   (special characters must be URL-encoded)
 *   MAIL_FROM  e.g. "SpendWise <you@gmail.com>"
 * Without them nothing is sent: the message is printed in the server log instead (fine for local development).
 */
export const mailConfigured = !!process.env.SMTP_URL;

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;

export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  const url = process.env.SMTP_URL;
  if (!url) {
    console.log(`\n[SpendWise] Email is not configured (SMTP_URL). Message for ${to}:\n  ${subject}\n  ${text.replace(/\n/g, "\n  ")}\n`);
    return false;
  }
  transport ??= nodemailer.createTransport(url);
  try {
    await transport.sendMail({ from: process.env.MAIL_FROM || "SpendWise <no-reply@localhost>", to, subject, text });
    return true;
  } catch (err) {
    console.error("[mail] could not send to", to, err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * The address to put in links. APP_URL when set (always do this in production, so a forged Host header can't
 * point a reset link at someone else's site); otherwise the address the request came to.
 */
export function publicBaseUrl(req: Request): string {
  if (APP_URL) return APP_URL;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
  const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

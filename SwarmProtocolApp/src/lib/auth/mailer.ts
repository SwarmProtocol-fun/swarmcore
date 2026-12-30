/**
 * Sends login codes through any mailbox or mail service that speaks SMTP
 * (SMTP_URL, MAIL_FROM). Outside production, with no SMTP_URL, the code is
 * printed to the server console instead. Server-only.
 */
import nodemailer, { type Transporter } from "nodemailer";
import { LoginError } from "./accounts";

let transport: Transporter | undefined;

export async function sendLoginCode(email: string, code: string): Promise<void> {
  const url = process.env.SMTP_URL;
  if (!url) {
    if (process.env.NODE_ENV === "production") {
      console.error("[auth] SMTP_URL isn't set, so login codes can't be sent.");
      throw new LoginError("We can't send emails right now. Please try again later.", 503);
    }
    console.info(`[auth] SMTP_URL isn't set. Login code for ${email}: ${code}`);
    return;
  }
  try {
    transport ??= nodemailer.createTransport(url);
    await transport.sendMail({
      from: process.env.MAIL_FROM || "Swarm Protocol <no-reply@swarmprotocol.fun>",
      to: { name: "", address: email },
      subject: `${code} is your Swarm Protocol code`,
      text: `Your Swarm Protocol code is ${code}\n\nEnter it on the page where you asked for it. It works for 10 minutes.\n\nDidn't ask for this? Ignore this email, and don't share the code with anyone.`,
    });
  } catch (err) {
    console.error("[auth] Sending a login code failed:", err instanceof Error ? err.message : err);
    throw new LoginError("We couldn't send the email. Please try again in a minute.", 502);
  }
}

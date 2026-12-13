import { createHmac, randomBytes } from "node:crypto";
import { expect, type Browser, type Page } from "@playwright/test";

export const SUPABASE = process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const API = process.env.E2E_API_URL ?? "http://localhost:8000";
const PUBLISHABLE = process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "";
// Test set-up only: the Auth admin key creates confirmed test users because public sign-up is disabled.
const SECRET = process.env.E2E_SUPABASE_SECRET_KEY ?? "";

export const RUN = randomBytes(4).toString("hex");
export const PASSWORD = `E2e-Passw0rd!-${RUN}`;

export type User = { key: string; email: string; name: string; id: string; totpSecret?: string };

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits). */
export function totp(secretB32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secretB32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const o = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export async function createUser(key: string, name: string, withProfile: boolean): Promise<User> {
  if (!SECRET || !PUBLISHABLE) throw new Error("Set E2E_SUPABASE_PUBLISHABLE_KEY and E2E_SUPABASE_SECRET_KEY (from `supabase status`).");
  const email = `e2e-${key}-${RUN}@example.com`;
  const r = await fetch(`${SUPABASE}/auth/v1/admin/users`, {
    method: "POST", headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  });
  if (!r.ok) throw new Error(`create user ${key}: ${r.status} ${await r.text()}`);
  const id = (await r.json()).id as string;
  if (withProfile) {
    const t = await fetch(`${SUPABASE}/auth/v1/token?grant_type=password`, {
      method: "POST", headers: { apikey: PUBLISHABLE, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }),
    });
    const token = (await t.json()).access_token as string;
    const p = await fetch(`${API}/api/me/profile`, {
      method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: name, job_title: "E2E tester" }),
    });
    if (!p.ok) throw new Error(`profile ${key}: ${p.status} ${await p.text()}`);
  }
  return { key, email, name, id };
}

/** Sign in through the real login page. If the user has a TOTP factor, complete the code step too. */
export async function signIn(browser: Browser, u: User): Promise<Page> {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(u.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  if (u.totpSecret) {
    await expect(page).toHaveURL(/\/mfa/);
    await page.getByLabel("Code").fill(totp(u.totpSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).not.toHaveURL(/\/mfa/);
  }
  return page;
}

/** Enrol an authenticator through the real MFA page, reading the key shown for manual entry. */
export async function enrolMfa(page: Page, u: User) {
  const secret = (await page.getByTestId("totp-secret").textContent())!.trim();
  u.totpSecret = secret;
  await page.getByLabel("Code").fill(totp(secret));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).not.toHaveURL(/\/mfa/);
}


/** Save a full-page screenshot for the test report when E2E_SCREENSHOTS is set to a folder. */
export async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SCREENSHOTS;
  if (!dir) return;
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

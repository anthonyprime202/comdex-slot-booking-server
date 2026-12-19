import { randomBytes, createHash } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "../db/client";
import { adminSessionTable } from "../db/schema";
import { audit, fail } from "./common";
import { decodePasswordHash } from "../config/password-hash";

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const cookieName = () =>
  Bun.env.NODE_ENV === "production" ? "__Host-comdex-admin" : "comdex-admin";
export function configuration() {
  const hash = decodePasswordHash(Bun.env.ADMIN_PASSWORD_HASH);
  const origins = (Bun.env.ADMIN_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!hash?.startsWith("$argon2id$") || !origins.length)
    fail(503, "ADMIN_NOT_CONFIGURED", "Administration is not configured.");
  for (const origin of origins) {
    const url = new URL(origin);
    if (
      url.origin !== origin ||
      (Bun.env.NODE_ENV === "production" && url.protocol !== "https:")
    )
      fail(
        503,
        "ADMIN_NOT_CONFIGURED",
        "Invalid administrator origin configuration.",
      );
  }
  return { hash, origins };
}
export function checkOrigin(request: Request) {
  const { origins } = configuration();
  const origin = request.headers.get("origin");
  if (origin && !origins.includes(origin))
    fail(403, "ORIGIN_FORBIDDEN", "Origin is not allowed.");
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    if (
      !origin ||
      !origins.includes(origin) ||
      request.headers.get("x-admin-csrf") !== "1"
    )
      fail(
        403,
        "CSRF_REJECTED",
        "An allowed Origin and X-Admin-CSRF: 1 are required.",
      );
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      fail(415, "JSON_REQUIRED", "Use application/json.");
  }
  return origin;
}
export function tokenFrom(request: Request) {
  const value = request.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(cookieName() + "="))
    ?.slice(cookieName().length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}
export function sessionCookie(token: string, expires: Date) {
  return `${cookieName()}=${token}; Path=/; HttpOnly; SameSite=Strict; Expires=${expires.toUTCString()}${Bun.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
export async function authenticate(request: Request) {
  const token = tokenFrom(request);
  if (!token) fail(401, "UNAUTHORIZED", "Administrator login required.");
  const [session] = await db
    .select()
    .from(adminSessionTable)
    .where(
      and(
        eq(adminSessionTable.tokenHash, digest(token)),
        gt(adminSessionTable.expiresAt, new Date()),
        eq(adminSessionTable.credentialVersion, digest(configuration().hash)),
      ),
    );
  if (!session) fail(401, "UNAUTHORIZED", "Session expired or revoked.");
  return session;
}
export async function login(password: string, request: Request) {
  const { hash } = configuration();
  // A single shared bucket limits password verification across all instances.
  const attempts =
    (await db.execute(sql`INSERT INTO admin_login_limit (key, attempts, resets_at) VALUES ('admin', 1, now() + interval '15 minutes')
    ON CONFLICT (key) DO UPDATE SET attempts = CASE WHEN admin_login_limit.resets_at <= now() THEN 1 ELSE admin_login_limit.attempts + 1 END,
    resets_at = CASE WHEN admin_login_limit.resets_at <= now() THEN now() + interval '15 minutes' ELSE admin_login_limit.resets_at END RETURNING attempts`)) as unknown as {
      attempts: number;
    }[];
  if (attempts[0].attempts > 10)
    fail(
      429,
      "LOGIN_RATE_LIMITED",
      "Too many attempts. Try again after 15 minutes.",
    );
  const valid = await Bun.password.verify(password, hash, "argon2id");
  if (!valid) {
    await db.transaction((tx) =>
      audit(
        tx,
        "login",
        "authentication",
        undefined,
        undefined,
        undefined,
        "failure",
      ),
    );
    fail(401, "INVALID_CREDENTIALS", "Invalid credentials.");
  }
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  await db.transaction(async (tx) => {
    const old = tokenFrom(request);
    if (old)
      await tx
        .delete(adminSessionTable)
        .where(eq(adminSessionTable.tokenHash, digest(old)));
    await tx
      .delete(adminSessionTable)
      .where(sql`${adminSessionTable.expiresAt} <= now()`);
    await tx
      .insert(adminSessionTable)
      .values({
        tokenHash: digest(token),
        credentialVersion: digest(hash),
        expiresAt,
      });
    await audit(tx, "login", "authentication");
  });
  return { cookie: sessionCookie(token, expiresAt), expiresAt };
}
export async function logout(request: Request, all = false) {
  const session = await authenticate(request);
  await db.transaction(async (tx) => {
    if (all) await tx.delete(adminSessionTable);
    else
      await tx
        .delete(adminSessionTable)
        .where(eq(adminSessionTable.tokenHash, session.tokenHash));
    await audit(tx, all ? "sessions.revoke-all" : "logout", "authentication");
  });
  return sessionCookie("", new Date(0));
}

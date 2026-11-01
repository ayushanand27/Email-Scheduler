/**
 * auth.ts - Google login and the session cookie.
 *
 * Real Google OAuth (no mock): /auth/google sends the browser to Google, Google returns to
 * /auth/google/callback with a code, we exchange it, create or update the user and set a signed
 * cookie (JWT). requireAuth() protects every API route. A random "state" cookie prevents
 * login-forgery. The redirect address is built from BACKEND_URL, so that variable must be the
 * public https address of the deployed app.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { OAuth2Client } from "google-auth-library";
import jwt from "jsonwebtoken";
import { randomBytes, randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { config } from "./config";
import { pool } from "./db";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  avatar: string | null;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: SessionUser;
  }
}

const COOKIE = "session";
const STATE_COOKIE = "oauth_state";
const isProd = config.NODE_ENV === "production" || config.BACKEND_URL.startsWith("https://");

const oauth = new OAuth2Client(
  config.GOOGLE_CLIENT_ID,
  config.GOOGLE_CLIENT_SECRET,
  `${config.BACKEND_URL}/auth/google/callback`
);

export const authRouter = Router();

/** Real Google OAuth: redirect to Google's consent screen. */
authRouter.get("/google", (_req, res) => {
  if (!config.GOOGLE_CLIENT_ID) {
    return res.status(501).send("Google OAuth is not configured on the server");
  }
  // CSRF protection: a random state that must come back unchanged in the callback.
  const state = randomBytes(16).toString("hex");
  res.cookie(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: isProd, maxAge: 10 * 60 * 1000 });
  const url = oauth.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email", "profile"],
    prompt: "select_account",
    state,
  });
  res.redirect(url);
});

authRouter.get("/google/callback", async (req, res) => {
  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;
  const expected = req.cookies?.[STATE_COOKIE] as string | undefined;
  res.clearCookie(STATE_COOKIE);
  if (!code || !state || state !== expected) {
    return res.redirect(`${config.FRONTEND_URL}/?error=login_failed`);
  }
  try {
    const { tokens } = await oauth.getToken(code);
    const ticket = await oauth.verifyIdToken({
      idToken: tokens.id_token!,
      audience: config.GOOGLE_CLIENT_ID,
    });
    const p = ticket.getPayload()!;
    if (p.email_verified === false) throw new Error("Google email is not verified");
    const user = await upsertUser({
      sub: p.sub,
      email: p.email ?? "",
      name: p.name ?? p.email ?? "User",
      avatar: p.picture ?? null,
    });
    setSession(res, user);
    res.redirect(`${config.FRONTEND_URL}/dashboard`);
  } catch (err) {
    console.error("[auth] google callback failed:", (err as Error).message);
    res.redirect(`${config.FRONTEND_URL}/?error=login_failed`);
  }
});

/** Local testing only (DEV_LOGIN=true). Lets automated tests log in without Google. */
authRouter.post("/dev-login", async (req, res) => {
  if (config.DEV_LOGIN !== "true") return res.status(404).end();
  const email = (req.body?.email as string) || "dev@example.test";
  const user = await upsertUser({ sub: `dev-${email}`, email, name: "Dev User", avatar: null });
  setSession(res, user);
  res.json({ user });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: "lax", secure: isProd });
  res.json({ ok: true });
});

export async function upsertUser(p: {
  sub: string;
  email: string;
  name: string;
  avatar: string | null;
}): Promise<SessionUser> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM users WHERE google_sub = ?", [
    p.sub,
  ]);
  if (rows[0]) {
    await pool.query("UPDATE users SET email=?, name=?, avatar=? WHERE id=?", [
      p.email,
      p.name,
      p.avatar,
      rows[0].id,
    ]);
    return { id: rows[0].id, email: p.email, name: p.name, avatar: p.avatar };
  }
  const id = randomUUID();
  // Two first logins can arrive together: the unique google_sub key decides, the loser just updates.
  await pool.query(
    `INSERT INTO users (id, google_sub, email, name, avatar) VALUES (?,?,?,?,?)
     ON DUPLICATE KEY UPDATE email=VALUES(email), name=VALUES(name), avatar=VALUES(avatar)`,
    [id, p.sub, p.email, p.name, p.avatar]
  );
  const [again] = await pool.query<RowDataPacket[]>("SELECT id FROM users WHERE google_sub = ?", [p.sub]);
  return { id: again[0].id, email: p.email, name: p.name, avatar: p.avatar };
}

export function signSession(user: SessionUser): string {
  return jwt.sign(user, config.JWT_SECRET, { expiresIn: "7d" });
}

function setSession(res: Response, user: SessionUser) {
  res.cookie(COOKIE, signSession(user), {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    maxAge: 7 * 24 * 3600 * 1000,
  });
}

/** The logged-in user of a request (cookie or Bearer token), or null. Does not send a response. */
export function sessionUser(req: Request): SessionUser | null {
  const header = req.headers.authorization;
  const token = (header?.startsWith("Bearer ") ? header.slice(7) : undefined) ?? (req.cookies?.[COOKIE] as string | undefined);
  if (!token) return null;
  try {
    const u = jwt.verify(token, config.JWT_SECRET, { algorithms: ["HS256"] }) as SessionUser;
    return { id: u.id, email: u.email, name: u.name, avatar: u.avatar };
  } catch {
    return null;
  }
}

/** Session from the httpOnly cookie (browser) or an `Authorization: Bearer` header (Postman). */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const token = bearer ?? (req.cookies?.[COOKIE] as string | undefined);
  if (!token) return res.status(401).json({ error: "Not logged in" });
  try {
    const u = jwt.verify(token, config.JWT_SECRET, { algorithms: ["HS256"] }) as SessionUser & { iat: number; exp: number };
    req.user = { id: u.id, email: u.email, name: u.name, avatar: u.avatar };
    next();
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
}

/**
 * Only for operator pages such as the Bull Board. If ADMIN_EMAILS is set, only those emails
 * get in (everyone else sees 403). If it is empty, any logged-in user is allowed.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const admins = config.ADMIN_EMAILS.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  // Closed by default in production: the board shows every user's jobs, so an operator must be named.
  if (admins.length === 0 && config.NODE_ENV === "production") {
    return res.status(403).send("Admin access is not configured (set ADMIN_EMAILS)");
  }
  if (admins.length > 0 && !admins.includes((req.user?.email ?? "").toLowerCase())) {
    return res.status(403).send("Admins only");
  }
  next();
}

/**
 * routes/senders.ts - the sender mailboxes of a user.
 *
 * Each user gets two Ethereal mailboxes on first login. Scheduled emails rotate across them, and
 * the hourly limit is counted per sender (so two senders can send twice as many per hour).
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { pool } from "../db";
import { createEtherealAccount } from "../mailer";
import { requireAuth } from "../auth";

export const sendersRouter = Router();
sendersRouter.use(requireAuth);

export interface SenderRow extends RowDataPacket {
  id: string;
  email: string;
}

async function createSender(userId: string): Promise<void> {
  const acc = await createEtherealAccount();
  await pool.query(
    `INSERT INTO senders (id, user_id, email, smtp_host, smtp_port, smtp_user, smtp_pass)
     VALUES (?,?,?,?,?,?,?)`,
    [randomUUID(), userId, acc.email, acc.host, acc.port, acc.user, acc.pass]
  );
}

/** Every user gets two Ethereal senders on first use, so "multiple senders" works out of the box. */
export async function ensureSenders(userId: string): Promise<SenderRow[]> {
  let [rows] = await pool.query<SenderRow[]>(
    "SELECT id, email FROM senders WHERE user_id = ? ORDER BY created_at",
    [userId]
  );
  if (rows.length < 2) {
    // Two requests can arrive together on a first login. A MySQL named lock lets only one create the
    // senders; the other waits, then sees them and creates nothing.
    const conn = await pool.getConnection();
    try {
      const [lock] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?, 30) AS got", [`senders:${userId}`]);
      if (Number(lock[0].got) !== 1) throw new Error("Could not set up sender mailboxes right now, try again");
      [rows] = await pool.query<SenderRow[]>(
        "SELECT id, email FROM senders WHERE user_id = ? ORDER BY created_at",
        [userId]
      );
      // top up to two (also repairs a user left with one sender after a half-finished first login)
      if (rows.length < 2) {
        for (let i = rows.length; i < 2; i++) await createSender(userId);
        [rows] = await pool.query<SenderRow[]>(
          "SELECT id, email FROM senders WHERE user_id = ? ORDER BY created_at",
          [userId]
        );
      }
    } finally {
      await conn.query("SELECT RELEASE_LOCK(?)", [`senders:${userId}`]);
      conn.release();
    }
  }
  return rows;
}

sendersRouter.get("/", async (req, res) => {
  res.json({ senders: await ensureSenders(req.user!.id) });
});

/** Most mailboxes one user may have (each one adds its own hourly limit and an SMTP connection). */
const MAX_SENDERS_PER_USER = 5;

sendersRouter.post("/", async (req, res) => {
  const [counted] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM senders WHERE user_id = ?", [req.user!.id]);
  if (Number(counted[0].n) >= MAX_SENDERS_PER_USER) {
    return res.status(429).json({ error: `At most ${MAX_SENDERS_PER_USER} sender mailboxes per user` });
  }
  await createSender(req.user!.id);
  res.status(201).json({ senders: await ensureSenders(req.user!.id) });
});

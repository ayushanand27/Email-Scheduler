/**
 * db.ts - MySQL connection and table setup.
 *
 * MySQL is the source of truth: every email, its status and its sender are stored here first.
 * Redis only holds the timers. Tables:
 *   users               who logged in with Google
 *   senders             the Ethereal SMTP mailboxes (two per user, used round-robin)
 *   emails              one row per recipient; status = scheduled | sending | sent | failed
 *   slack_integrations  the Slack webhook each user connected
 *   webhook_endpoints   the URLs a user wants us to call (with a signing secret each)
 *   webhook_deliveries  one row per event per endpoint: the delivery log (status, attempts, HTTP answer)
 * migrate() runs on every start and only creates what is missing, so it is safe to repeat.
 */
import type { RowDataPacket } from "mysql2";
import mysql from "mysql2/promise";
import { config } from "./config";

// TLS for managed MySQL. The server certificate is always verified: against the CA you give in
// MYSQL_SSL_CA (managed providers such as Aiven), or against the system's trusted CAs if none is given.
const ssl =
  config.MYSQL_SSL !== "true"
    ? undefined
    : config.MYSQL_SSL_CA
      ? { ca: config.MYSQL_SSL_CA.replace(/\\n/g, "\n"), rejectUnauthorized: true }
      : { rejectUnauthorized: true };

export const pool = mysql.createPool({
  host: config.MYSQL_HOST,
  port: config.MYSQL_PORT,
  user: config.MYSQL_USER,
  password: config.MYSQL_PASSWORD,
  database: config.MYSQL_DATABASE,
  ssl,
  waitForConnections: true,
  connectionLimit: 20,
  timezone: "Z",
});

/** Create the database (if needed) and all tables. Safe to run on every boot. */
export async function migrate(): Promise<void> {
  const root = await mysql.createConnection({
    host: config.MYSQL_HOST,
    port: config.MYSQL_PORT,
    user: config.MYSQL_USER,
    password: config.MYSQL_PASSWORD,
    ssl,
  });
  await root.query(
    `CREATE DATABASE IF NOT EXISTS \`${config.MYSQL_DATABASE}\` CHARACTER SET utf8mb4`
  );
  await root.end();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id CHAR(36) PRIMARY KEY,
      google_sub VARCHAR(64) NOT NULL UNIQUE,
      email VARCHAR(255) NOT NULL,
      name VARCHAR(255) NOT NULL,
      avatar VARCHAR(512) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS senders (
      id CHAR(36) PRIMARY KEY,
      user_id CHAR(36) NOT NULL,
      email VARCHAR(255) NOT NULL,
      smtp_host VARCHAR(255) NOT NULL,
      smtp_port INT NOT NULL,
      smtp_user VARCHAR(255) NOT NULL,
      smtp_pass VARCHAR(255) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_senders_user (user_id)
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS emails (
      id CHAR(36) PRIMARY KEY,
      user_id CHAR(36) NOT NULL,
      sender_id CHAR(36) NOT NULL,
      recipient VARCHAR(320) NOT NULL,
      subject VARCHAR(998) NOT NULL,
      body MEDIUMTEXT NOT NULL,
      scheduled_at DATETIME(3) NOT NULL,
      status ENUM('scheduled','sending','sent','failed') NOT NULL DEFAULT 'scheduled',
      claimed_at DATETIME(3) NULL,
      sent_at DATETIME(3) NULL,
      attempts INT NOT NULL DEFAULT 0,
      hourly_limit INT NOT NULL,
      seq INT NOT NULL DEFAULT 0,
      error TEXT NULL,
      preview_url VARCHAR(512) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_emails_user_status (user_id, status, scheduled_at),
      INDEX idx_emails_status_sched (status, scheduled_at)
    )`);

  // Full-text search index (MySQL's built-in search, used when Elasticsearch is not configured).
  // Best effort: if it can not be created, search falls back to LIKE and nothing else is affected.
  try {
    const [idx] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = 'emails' AND index_name = 'ft_emails_search' LIMIT 1`
    );
    if (idx.length === 0) {
      await pool.query("ALTER TABLE emails ADD FULLTEXT INDEX ft_emails_search (recipient, subject, body)");
    }
  } catch (err) {
    console.error("[db] full-text index not created, search will use LIKE:", (err as Error).message);
  }

  // /health looks at the last 15 minutes of sends; without this index that is a full table scan.
  try {
    const [sidx] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = 'emails' AND index_name = 'idx_emails_sent_at' LIMIT 1`
    );
    if (sidx.length === 0) await pool.query("ALTER TABLE emails ADD INDEX idx_emails_sent_at (sent_at)");
  } catch (err) {
    console.error("[db] sent_at index not created:", (err as Error).message);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS slack_integrations (
      user_id CHAR(36) PRIMARY KEY,
      webhook_url VARCHAR(512) NOT NULL,
      channel VARCHAR(255) NULL,
      team VARCHAR(255) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id CHAR(36) PRIMARY KEY,
      user_id CHAR(36) NOT NULL,
      url VARCHAR(2048) NOT NULL,
      secret VARCHAR(80) NOT NULL,
      events VARCHAR(255) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_wh_endpoints_user (user_id)
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id CHAR(36) PRIMARY KEY,
      endpoint_id CHAR(36) NOT NULL,
      user_id CHAR(36) NOT NULL,
      event_id CHAR(36) NOT NULL,
      event_type VARCHAR(64) NOT NULL,
      payload MEDIUMTEXT NOT NULL,
      status ENUM('pending','delivered','failed') NOT NULL DEFAULT 'pending',
      attempts INT NOT NULL DEFAULT 0,
      response_status INT NULL,
      error VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_attempt_at DATETIME(3) NULL,
      delivered_at DATETIME(3) NULL,
      INDEX idx_wh_deliveries_user (user_id, created_at),
      INDEX idx_wh_deliveries_endpoint (endpoint_id)
    )`);
}

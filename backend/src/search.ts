/**
 * search.ts - Elasticsearch indexing and search for emails.
 *
 * Every scheduled email is indexed so the dashboard search box can find it by subject, body or
 * address. Elasticsearch is "best effort": if it is not configured or is down, the app keeps
 * working and falls back to a MySQL LIKE search, so search never blocks scheduling or sending.
 */
import { Client } from "@elastic/elasticsearch";
import { config } from "./config";
import { pool } from "./db";
import type { RowDataPacket } from "mysql2";
import { toBooleanQuery } from "./searchQuery";

const INDEX = "emails";
const es = config.ES_URL
  ? new Client({
      node: config.ES_URL,
      ...(config.ES_API_KEY
        ? { auth: { apiKey: config.ES_API_KEY } }
        : config.ES_USERNAME
          ? { auth: { username: config.ES_USERNAME, password: config.ES_PASSWORD } }
          : {}),
    })
  : null;

export interface EmailDoc {
  id: string;
  userId: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  scheduledAt: string;
  sentAt?: string | null;
}

export const searchEnabled = es !== null;

export async function ensureIndex(): Promise<void> {
  if (!es) return;
  const exists = await es.indices.exists({ index: INDEX });
  if (!exists) {
    await es.indices.create({
      index: INDEX,
      mappings: {
        properties: {
          userId: { type: "keyword" },
          recipient: { type: "text", fields: { raw: { type: "keyword" } } },
          subject: { type: "text" },
          body: { type: "text" },
          status: { type: "keyword" },
          scheduledAt: { type: "date" },
          sentAt: { type: "date" },
        },
      },
    });
  }
}

/**
 * Re-index every email from MySQL (batches of 500, same _id so it is safe to repeat). Run at boot:
 * the embedded search engine keeps its data in the container, so after a restart it starts empty
 * and this fills it again. MySQL stays the source of truth.
 */
export async function rebuildIndex(): Promise<number> {
  if (!es) return 0;
  let lastId = "";
  let total = 0;
  for (;;) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, user_id, recipient, subject, body, status, scheduled_at, sent_at
         FROM emails WHERE id > ? ORDER BY id LIMIT 500`,
      [lastId]
    );
    if (rows.length === 0) break;
    const iso = (v: unknown) => (v ? new Date(v as string | Date).toISOString() : null);
    await indexEmails(
      rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        recipient: r.recipient,
        subject: r.subject,
        body: r.body,
        status: r.status,
        scheduledAt: iso(r.scheduled_at) as string,
        sentAt: iso(r.sent_at),
      }))
    );
    total += rows.length;
    lastId = rows[rows.length - 1].id as string;
  }
  return total;
}

/** Index/update is best effort: MySQL stays the source of truth, ES never blocks sending. */
export async function indexEmails(docs: EmailDoc[]): Promise<void> {
  if (!es || docs.length === 0) return;
  try {
    const operations = docs.flatMap((d) => [
      { index: { _index: INDEX, _id: d.id } },
      { ...d },
    ]);
    await es.bulk({ operations, refresh: false });
  } catch (err) {
    console.error("[search] index failed:", (err as Error).message);
  }
}

export async function updateEmailStatus(
  id: string,
  patch: { status: string; sentAt?: string | null; scheduledAt?: string }
): Promise<void> {
  if (!es) return;
  try {
    // Re-index the whole document from MySQL instead of a partial update: it works on Elasticsearch
    // and also on compatible engines (ZincSearch replaces the document on a partial update).
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT id, user_id, recipient, subject, body, status, scheduled_at, sent_at FROM emails WHERE id = ?",
      [id]
    );
    const r = rows[0];
    if (!r) return;
    const iso = (v: unknown) => (v ? new Date(v as string | Date).toISOString() : null);
    await indexEmails([
      {
        id: r.id,
        userId: r.user_id,
        recipient: r.recipient,
        subject: r.subject,
        body: r.body,
        status: patch.status ?? r.status,
        scheduledAt: patch.scheduledAt ?? (iso(r.scheduled_at) as string),
        sentAt: patch.sentAt !== undefined ? patch.sentAt : iso(r.sent_at),
      },
    ]);
  } catch (err) {
    console.error("[search] update failed:", (err as Error).message);
  }
}

export interface SearchHit {
  id: string;
}

/** Full-text search over recipient, subject and body for one user. */
export async function searchEmailIds(
  userId: string,
  q: string,
  statuses: string[],
  limit: number
): Promise<{ ids: string[]; engine: "elasticsearch" | "mysql" }> {
  if (es) {
    try {
      const res = await es.search<EmailDoc>({
        index: INDEX,
        size: limit,
        query: {
          bool: {
            filter: [{ term: { userId } }, { terms: { status: statuses } }],
            // A should-list inside must (same meaning as one multi_match). ZincSearch does not run
            // a multi_match placed directly inside bool.must, but runs this form; Elasticsearch runs both.
            must: [
              {
                bool: {
                  should: [
                    { match: { subject: { query: q, boost: 2, fuzziness: "AUTO" } } },
                    { match: { recipient: { query: q, fuzziness: "AUTO" } } },
                    { match: { body: { query: q, fuzziness: "AUTO" } } },
                  ],
                  minimum_should_match: 1,
                },
              },
            ],
          },
        },
      });
      return { ids: res.hits.hits.map((h) => h._id as string), engine: "elasticsearch" };
    } catch (err) {
      console.error("[search] ES query failed, falling back to MySQL:", (err as Error).message);
    }
  }
  // 1) MySQL full-text search, ranked by relevance (used when Elasticsearch is off or failed).
  const boolQuery = toBooleanQuery(q);
  if (boolQuery) {
    try {
      const [ft] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM emails
         WHERE user_id = ? AND status IN (?) AND MATCH(recipient, subject, body) AGAINST (? IN BOOLEAN MODE)
         ORDER BY MATCH(recipient, subject, body) AGAINST (? IN BOOLEAN MODE) DESC, scheduled_at DESC LIMIT ?`,
        [userId, statuses, boolQuery, boolQuery, limit]
      );
      if (ft.length > 0) return { ids: ft.map((r) => r.id as string), engine: "mysql" };
    } catch (err) {
      console.error("[search] full-text failed, using LIKE:", (err as Error).message);
    }
  }
  // 2) LIKE fallback: short words, partial words inside a word, or no full-text index.
  const like = `%${q}%`;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM emails
     WHERE user_id = ? AND status IN (?) AND (recipient LIKE ? OR subject LIKE ? OR body LIKE ?)
     ORDER BY scheduled_at DESC LIMIT ?`,
    [userId, statuses, like, like, like, limit]
  );
  return { ids: rows.map((r) => r.id as string), engine: "mysql" };
}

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
    await es.update({ index: INDEX, id, doc: patch, doc_as_upsert: false });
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
            must: [
              {
                multi_match: {
                  query: q,
                  fields: ["subject^2", "recipient", "body"],
                  fuzziness: "AUTO",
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

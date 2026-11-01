/**
 * es-compat.ts - checks that the Elasticsearch client code in src/search.ts works against an
 * Elasticsearch-compatible engine (used to try ZincSearch). Run with ES_URL, ES_USERNAME and
 * ES_PASSWORD set:  npx tsx test/es-compat.ts
 * search.ts swallows Elasticsearch errors on purpose (it falls back to MySQL), so this script
 * counts console.error output and demands engine === "elasticsearch" to avoid false passes.
 */
let errors = 0;
const origError = console.error;
console.error = (...a: unknown[]) => {
  errors++;
  origError(...a);
};

async function main() {
  const { ensureIndex, indexEmails, updateEmailStatus, searchEmailIds } = await import("../src/search");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const checks: [string, boolean, string?][] = [];
  const docs = ["a", "b", "c"].map((k, i) => ({
    id: `id-${k}`,
    userId: i === 2 ? "other-user" : "user-1",
    recipient: `${k}@example.com`,
    subject: i === 0 ? "Quarterly invoice reminder" : "Team lunch on Friday",
    body: i === 0 ? "Please pay the invoice" : "Pizza at noon",
    status: "scheduled",
    scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
  }));
  await ensureIndex();
  await ensureIndex(); // second call must not fail (index already exists)
  await indexEmails(docs);
  await wait(2500);
  const hit = await searchEmailIds("user-1", "invoice", ["scheduled", "sent"], 10);
  checks.push(["search finds the invoice mail via the engine", hit.engine === "elasticsearch" && hit.ids.includes("id-a"), JSON.stringify(hit)]);
  checks.push(["search does not return other mails", !hit.ids.includes("id-b"), JSON.stringify(hit)]);
  const other = await searchEmailIds("user-1", "lunch", ["scheduled"], 10);
  checks.push(["user filter hides another user's mail", other.engine === "elasticsearch" && other.ids.includes("id-b") && !other.ids.includes("id-c"), JSON.stringify(other)]);
  await updateEmailStatus("id-a", { status: "sent", sentAt: new Date().toISOString() });
  await wait(2500);
  const sent = await searchEmailIds("user-1", "invoice", ["sent"], 10);
  const notScheduled = await searchEmailIds("user-1", "invoice", ["scheduled"], 10);
  checks.push(["status update is visible in search", sent.engine === "elasticsearch" && sent.ids.includes("id-a") && !notScheduled.ids.includes("id-a"), JSON.stringify({ sent, notScheduled })]);
  checks.push(["no Elasticsearch errors were logged", errors === 0, `${errors} errors`]);
  let failed = 0;
  for (const [name, ok, info] of checks) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + info}`);
    if (!ok) failed++;
  }
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.log("FAIL  crashed:", (e as Error).message);
  process.exit(1);
});

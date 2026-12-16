// Wikidata Query Service client: POST, retries, and a disk cache keyed by the query text
// (delete .cache/wdqs/ to refetch)
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "flow-of-history/0.1 (https://github.com/Paskvil/flow-of-history)"; // Wikimedia asks for a contact in the UA
const CACHE = new URL("../.cache/wdqs/", import.meta.url);
const ENTITY = "http://www.wikidata.org/entity/";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** runs a SPARQL query, returns rows of plain strings (entity URIs shortened to Q-ids) */
export async function query(sparql) {
	const key = createHash("sha1").update(sparql).digest("hex");
	const file = new URL(`${key}.json`, CACHE);
	try {
		return JSON.parse(await readFile(file, "utf8"));
	} catch {}
	let lastError;
	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			const res = await fetch(ENDPOINT, {
				method: "POST",
				headers: {
					"User-Agent": USER_AGENT,
					Accept: "application/sparql-results+json",
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: new URLSearchParams({ query: sparql }),
				signal: AbortSignal.timeout(120_000),
			});
			if (res.status === 429) {
				await sleep(1000 * Number(res.headers.get("retry-after") ?? 30));
				continue;
			}
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const json = await res.json();
			const rows = json.results.bindings.map((b) =>
				Object.fromEntries(
					Object.entries(b).map(([k, v]) => [k, v.type === "uri" && v.value.startsWith(ENTITY) ? v.value.slice(ENTITY.length) : v.value]),
				),
			);
			await mkdir(CACHE, { recursive: true });
			await writeFile(file, JSON.stringify(rows));
			await sleep(300); // be polite
			return rows;
		} catch (e) {
			lastError = e;
			console.warn(`  query failed (${e.message}), retry ${attempt + 1}`);
			await sleep(5000 * (attempt + 1));
		}
	}
	throw lastError;
}

/** runs `make(valuesClause)` for each chunk of ids, concatenating the rows */
export async function batched(ids, size, make) {
	const out = [];
	for (let i = 0; i < ids.length; i += size) {
		const values = ids.slice(i, i + size).map((id) => `wd:${id}`).join(" ");
		out.push(...(await query(make(values))));
		if (ids.length > size) process.stdout.write(`  ${Math.min(i + size, ids.length)}/${ids.length}\r`);
	}
	return out;
}

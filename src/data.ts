// data shapes written by pipeline/build.mjs, and loading them

export interface Span {
	from: string; // source date string, for display
	to: string | null; // null = still exists
	f: number; // middle of the start date, fractional astronomical year
	ff: number; // width of the start date's uncertainty, years
	t: number | null;
	tf: number | null;
}

export interface Ruler extends Span {
	wd: string; // the person, same across all their terms and polities
	name: string;
	wiki?: string;
	imp?: number; // number of Wikipedia languages with an article
	born?: string;
	died?: string;
	via?: string; // the folded period (or polity) it came through
	src?: "wp" | "fix"; // the Wikipedia layer or an override's rulerFixes - else Wikidata
	row: number; // sub-row inside the polity's bar (overlapping terms), set on load
	alone: boolean; // overlaps no other term: drawn at full bar height
}

export interface Polity extends Span {
	id: string;
	name: string;
	wiki: string;
	nominalTo?: string; // cut to its real end by an override, it lasted in name until then (Castile 1230, 1833)
	wd: string;
	imp: number; // number of Wikipedia languages with an article
	regions: string[];
	after?: string[]; // predecessors
	ended?: { how: "conquered" | "annexed" | "overthrown" | "dissolved"; by?: string; note?: string }; // no successor in `by` (a polity id): a conquest is no link
	rc?: string; // rulers chunk
	memberOf?: Membership[];
	periods?: Period[]; // folded periods (Francoist Spain in Spain), not drawn yet
	rulers?: Ruler[];
	rows: number; // number of ruler sub-rows
	reach?: [number, number]; // years covered by the bar or any ruler term - terms can stick out (Snegur before Moldova)
	free?: [number, number]; // set by the layout: the stretch of its lane no other polity's bar takes - terms are clipped to it
}

export interface Period extends Omit<Span, "to"> {
	name: string;
	wiki?: string;
	wd: string;
	to?: string; // the build leaves it out for a period that still lasts
}

/** a war, battle, siege or treaty with at least one of our polities taking part */
export interface HistEvent {
	id: string; // Wikidata id
	name: string;
	wiki?: string;
	imp: number; // number of Wikipedia languages with an article
	kind: "war" | "battle" | "siege" | "treaty";
	f: number;
	ff: number;
	t?: number;
	tf?: number;
	parts: string[]; // polity ids, no sides (Wikidata only lists participants)
	of?: string; // the war a battle belongs to
}

/** a league, alliance or confederation a polity belonged to (or a polity of ours, e.g. the Holy Roman Empire) */
export interface Membership {
	wd: string;
	id?: string; // set when the organisation is one of our polities
	name?: string; // otherwise its name and article
	wiki?: string;
	from?: string;
	to?: string;
}

export interface Region {
	id: string;
	name: string;
	hue?: number;
	children?: Region[];
}

interface Manifest {
	regions: Region[];
	polities: string;
	rulers: Record<string, string>;
	events?: string;
	axis?: Axis;
}

/** the time axes: era-defining wars (with a stripe through the chart) and key dates, hand-curated */
export interface Axis {
	eras: (Span & { name: string; wiki: string })[];
	dates: (Span & { label: string; name: string; wiki: string })[];
}
export type AxisItem = Axis["eras"][number] | Axis["dates"][number];

const BASE = "/data/";

export const NOW = new Date().getFullYear() + new Date().getMonth() / 12;
export const endOf = (s: Pick<Span, "t">) => s.t ?? NOW;

export async function loadData() {
	const manifest: Manifest = await (await fetch(`${BASE}manifest.json`, { cache: "no-cache" })).json();
	const polities: Polity[] = await (await fetch(BASE + manifest.polities)).json();
	for (const p of polities) p.rows = 1;
	return { manifest, polities, byId: new Map(polities.map((p) => [p.id, p])) };
}

const loaded = new Map<string, Promise<void>>();

/** fetches a rulers chunk once, attaches the rulers to their polities */
export function loadRulers(manifest: Manifest, chunk: string, byId: Map<string, Polity>) {
	if (!loaded.has(chunk))
		loaded.set(
			chunk,
			fetch(BASE + manifest.rulers[chunk])
				.then((r) => r.json())
				.then((data: Record<string, Ruler[]>) => {
					for (const [id, rulers] of Object.entries(data)) {
						const p = byId.get(id);
						if (!p) continue;
						p.rows = packRows((p.rulers = rulers));
						p.reach = [Math.min(p.f - p.ff / 2, ...rulers.map((r) => r.f)), Math.max(endOf(p) + (p.tf ?? 0) / 2, ...rulers.map(endOf))];
					}
				}),
		);
	return loaded.get(chunk)!;
}

let eventsLoad: Promise<HistEvent[]> | null = null;

/** fetches the events chunk once (only when a polity is selected or something is pinned) */
export function loadEvents(manifest: Manifest) {
	return (eventsLoad ??= manifest.events ? fetch(BASE + manifest.events).then((r) => r.json() as Promise<HistEvent[]>) : Promise.resolve([]));
}

/** "1453", "1337 – 1453" */
export function eventDates(e: HistEvent) {
	const y = (v: number) => formatYear(Math.floor(v));
	return e.t !== undefined && Math.floor(e.t) !== Math.floor(e.f) ? `${y(e.f)} – ${y(e.t)}` : y(e.f);
}

/** greedy interval packing: assigns `row` so overlapping terms don't share a row, returns the row count */
function packRows(rulers: Ruler[]) {
	const ends: number[] = [];
	for (const r of rulers) {
		// a term that starts a few days before the previous one ends (same-day handover, fuzzy dates) is no overlap
		const slack = Math.max(r.ff, 0.05);
		let row = ends.findIndex((e) => e <= r.f + slack);
		if (row < 0) row = ends.push(0) - 1;
		ends[row] = endOf(r);
		r.row = row;
		r.alone = true;
	}
	// rulers are sorted by start: a term overlaps the following ones that start before it ends
	for (let i = 0; i < rulers.length; i++)
		for (let j = i + 1; j < rulers.length && rulers[j].f + Math.max(rulers[j].ff, 0.05) < endOf(rulers[i]); j++) rulers[i].alone = rulers[j].alone = false;
	return Math.max(1, Math.min(ends.length, 4));
}

/** "-43" -> "44 BC", "1792-09-21" -> "21 Sep 1792", "1700~c?" -> "c. 17th century" */
export function formatDate(s: string | null) {
	if (s === null) return "today";
	const m = /^(-?\d+)(?:-(\d\d))?(?:-(\d\d))?(~[dcm])?(\?)?$/.exec(s);
	if (!m) return s;
	const y = Number(m[1]);
	const circa = m[5] ? "c. " : "";
	if (m[4] === "~c") {
		const c = y > 0 ? Math.ceil(y / 100) : Math.floor((1 - y) / 100) + 1;
		return `${circa}${ordinal(c)} century${y > 0 ? "" : " BC"}`;
	}
	if (m[4] === "~m") return `${circa}${ordinal(y > 0 ? Math.ceil(y / 1000) : Math.floor((1 - y) / 1000) + 1)} millennium${y > 0 ? "" : " BC"}`;
	const year = m[4] === "~d" ? (y > 0 ? `${y}s` : `${Math.floor((1 - y) / 10) * 10}s BC`) : formatYear(y);
	const month = m[2] ? MONTHS[Number(m[2]) - 1] + " " : "";
	const day = m[3] ? Number(m[3]) + " " : "";
	return circa + day + month + year;
}

export const formatYear = (y: number) => (y <= 0 ? `${1 - y} BC` : `${y}`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ordinal = (n: number) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");

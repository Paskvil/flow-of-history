// build the app's data: data/wd/*.json + data/wp/*.json + data/overrides/*.json -> public/data/ (manifest + hashed chunks)
// usage: node pipeline/build.mjs [--min-importance N]
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { inRegion, leafRegions, parseDate } from "./lib.mjs";

const arg = (name, dflt) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : dflt;
};
const MIN_IMPORTANCE = Number(arg("min-importance", 10)); // the app filters further ("detail": 50 / 30 / 10)
const NOW = new Date().getFullYear() + (new Date().getMonth() + 1) / 12; // fractional, so a term that began this November still counts
const RULER_SLACK = 25; // years a ruler's term may stick out of its polity's span (fuzzy dates)

const root = new URL("../", import.meta.url);
const readJson = async (p) => JSON.parse(await readFile(new URL(p, root), "utf8"));
const readDir = async (dir) => {
	try {
		return (await readdir(new URL(dir, root))).filter((f) => f.endsWith(".json"));
	} catch {
		return [];
	}
};

const regions = (await readJson("data/regions.json")).regions;
const leaves = leafRegions(regions);
const topOf = (leafId) => leafId.split(".")[0];
const report = { dropped: [], rulersDropped: 0, rulersEndInferred: 0, rulersMerged: 0 };

// load source files, apply overrides (top-level keys replace, "exclude": true drops the polity)
const overrides = new Map(await Promise.all((await readDir("data/overrides/")).map(async (f) => [f.slice(0, -5), await readJson(`data/overrides/${f}`)])));
const wpSources = await readJson("data/curated/wp-sources.json").catch(() => ({}));
const wpRulers = new Map(await Promise.all((await readDir("data/wp/")).map(async (f) => [f.slice(0, -5), (await readJson(`data/wp/${f}`)).rulers])));
const sources = [];
const wpLost = [];
// an excluded umbrella item (Ancient Rome) can hand its event participations to its parts: "redirect": [ids] in its
// override, each event goes to the part that exists at the event's start
const redirects = new Map();
for (const f of await readDir("data/wd/")) {
	const id = f.slice(0, -5);
	const wd = await readJson(`data/wd/${f}`);
	// Wikipedia rulers (data/wp/) fill polities Wikidata has none for, or join Wikidata's with "rulers": "merge" in
	// wp-sources.json (Duchy of Milan); a ruler without an article gets a local id
	const wpList = wpRulers.get(id)?.map((r) => ({ ...r, name: r.label ?? r.name, wd: r.wd ?? `wp:${id}/${r.name}`, wp: true }));
	const wp = wpList && (!wd.rulers?.length ? wpList : wpSources[id]?.rulers === "merge" ? [...wd.rulers, ...wpList] : null);
	const src = { id, ...wd, ...(wp && { rulers: wp }), ...overrides.get(id) };
	// Wikipedia rulers that can never show: the wp-sources.json entry likely sits on the wrong item (the city
	// `venice` instead of `republic-of-venice`) or lacks "rulers": "merge"
	const lost = (why) => wpList?.length && wpLost.push(`${id}: ${wpList.length} Wikipedia rulers never show - ${why}`);
	if (wpList?.length && !wp) lost(`Wikidata has rulers, add "rulers": "merge"`);
	if (src.redirect) redirects.set(id, { wd: src.wd, to: src.redirect });
	if (src.exclude) {
		lost("the polity is excluded");
		continue;
	}
	if (src.importance < MIN_IMPORTANCE && !src.keep) {
		lost(`under ${MIN_IMPORTANCE} languages, below the build cut`);
		continue;
	}
	if (!src.from) {
		report.dropped.push(`${id}: no start date`);
		lost("no start date");
		continue;
	}
	if (!src.to && !src.state && !src.keep) {
		report.dropped.push(`${id}: no end date and not a current state (a city?)`);
		lost("no end date and not a current state (a city? use the polity's own item, or give it a \"to\" override)");
		continue;
	}
	src.regions ??= leaves.filter((l) => src.point && inRegion(src.point, l)).map((l) => l.id);
	if (!src.regions.length) {
		report.dropped.push(`${id}: no region`);
		lost("no region");
		continue;
	}
	sources.push(src);
}
// ruler fixes in an override, applied to the track as shown (after the periods fold in, a period's own before it does): "rulerFixes": { "drop": [...],
// "move": { key: "<polity id>" }, "add": [{ name, from, to?, wd?, wiki?, why? }] }. a key is a Wikidata id (safer, labels
// change), the name as shown, or "via:<period id>" for all rulers a folded period brought (the Convention's presidents)
const fixMatches = (r, key) => r.wd === key || r.name === key || (key.startsWith("via:") && r.viaId === key.slice(4));
const moved = [];
function applyFixes(s) {
	const fx = s.rulerFixes;
	if (!fx) return;
	const unused = (keys) => keys.filter((k) => !(s.rulers ?? []).some((r) => fixMatches(r, k)));
	const missing = [...unused(fx.drop ?? []), ...unused(Object.keys(fx.move ?? {}))];
	if (missing.length) console.warn(`  warning: ${s.id}: rulerFixes match no ruler: ${missing.join(", ")}`);
	for (const [k, to] of Object.entries(fx.move ?? {})) {
		if (!sources.some((t) => t.id === to)) console.warn(`  warning: ${s.id}: rulerFixes move to ${to}, which isn't built`);
		moved.push(...(s.rulers ?? []).filter((r) => fixMatches(r, k)).map((r) => [to, { ...r, via: s.name, viaId: s.id }]));
	}
	const out = [...(fx.drop ?? []), ...Object.keys(fx.move ?? {})];
	s.rulers = (s.rulers ?? []).filter((r) => !out.some((k) => fixMatches(r, k)));
	for (const { why, ...r } of fx.add ?? []) {
		try {
			parseDate(r.from);
			if (r.to) parseDate(r.to);
		} catch {
			throw new Error(`${s.id}: rulerFixes add "${r.name}": bad date (use 1535-10-24, 1535-10, 1535, -679?, 1530~d)`);
		}
		s.rulers.push({ ...r, wd: r.wd ?? `fix:${s.id}/${r.name}`, wp: true, fix: true });
	}
}

// periods of another polity (Francoist Spain of Spain, `periodOf` in an override or `period` in wp-sources.json): folded
// into it - their rulers join its track, links, events and memberships point to it, they get no lane of their own
const folded = new Map(); // period id -> the polity it belongs to
for (const s of sources) {
	const of = s.periodOf ?? wpSources[s.id]?.period;
	const parent = of && sources.find((p) => p.id === of);
	if (of && !parent) report.dropped.push(`${s.id}: period of ${of}, which isn't built - kept as its own polity`);
	if (!parent) continue;
	// a period outside its polity's bar (Italian Social Republic before the Republic of Italy) would hang out of it: keep its lane
	const end = (x) => (x.to ? parseDate(x.to).y : Infinity);
	if (end(s) <= parseDate(parent.from).y || parseDate(s.from).y >= end(parent)) {
		report.periodsOutside = [...(report.periodsOutside ?? []), `${s.id}: outside ${of} (${parent.from} .. ${parent.to ?? ""}) - kept as its own polity`];
		continue;
	}
	applyFixes(s); // a period's own fixes (the First Hellenic Republic's rulers) apply before it folds in
	parent.rulers = [...(parent.rulers ?? []), ...(s.rulers ?? []).map((r) => ({ ...r, via: s.name, viaId: s.id }))];
	parent.memberOf = [...(parent.memberOf ?? []), ...(s.memberOf ?? [])];
	parent.periods = [...(parent.periods ?? []), { name: s.name, ...(s.wiki && { wiki: s.wiki }), wd: s.wd, from: s.from, ...(s.to && { to: s.to }) }];
	folded.set(s.id, parent);
}
for (const id of folded.keys()) sources.splice(sources.findIndex((s) => s.id === id), 1);

for (const s of sources) applyFixes(s);
for (const [to, r] of moved) {
	const t = sources.find((x) => x.id === to);
	if (t) t.rulers = [...(t.rulers ?? []), r];
}
const byWd = new Map(sources.map((s) => [s.wd, s]));
for (const p of sources) for (const per of p.periods ?? []) byWd.set(per.wd, p);

// a current state whose Wikidata inception claims continuity with its own predecessors (Hungary "1000",
// next to the Kingdom of Hungary) starts when the first of those predecessors ends
const preds = (s) => [
	...(s.rel ?? []).filter((r) => r.type === "replaces" || r.type === "follows").map((r) => byWd.get(r.wd)),
	...sources.filter((o) => o.rel?.some((r) => (r.type === "replacedBy" || r.type === "followedBy") && r.wd === s.wd)),
].filter((p) => p && p !== s && p.to);
for (const s of sources) {
	if (s.to || !s.state || overrides.get(s.id)?.from) continue;
	const start = parseDate(s.from).y;
	const ends = preds(s).map((p) => p.to).filter((to) => parseDate(to).y > start + 150); // short overlaps are real (FRG vs GDR)
	if (!ends.length) continue;
	const first = ends.reduce((a, b) => (parseDate(a).y >= parseDate(b).y ? a : b)); // the latest: no start while a predecessor still exists (Russia: RSFSR 1922, USSR 1991)
	report.restarted = [...(report.restarted ?? []), `${s.id}: ${s.from} -> ${first}`];
	s.from = first;
}

const span = (from, to) => {
	if (to === from) {
		// one date for both ends ("Mursili II (-1300~d)", "Colmán Mór (c. 574)"): the term lasts that day/month/year/decade, a circa is no length.
		// it starts where any term with that start date starts (mid-interval), so it doesn't reach into its neighbours
		const { y, fade } = parseDate(from.replace(/\?$/, ""));
		return { from, to, f: round(y), ff: 0, t: round(y + Math.max(fade, 1 / 365.25)), tf: 0 };
	}
	const f = parseDate(from);
	const t = to ? parseDate(to) : null;
	return { from, to: to ?? null, f: round(f.y), ff: round(f.fade), t: t && round(t.y), tf: t && round(t.fade) };
};
const round = (x) => Math.round(x * 1000) / 1000;

const polities = [];
const redirectedWd = new Set([...redirects.values()].map((r) => r.wd)); // "member of Ancient Rome" (Byzantium) is dropped
// a folded period's membership of its own polity (DFY "member of" Yugoslavia) would make the polity a member of itself
const keptMembership = (s, m) => !redirectedWd.has(m.wd) && byWd.get(m.wd)?.id !== s.id;
// a polity and its folded periods can hold the same membership (France and the Fourth Republic in NATO): keep the earliest
for (const s of sources)
	if (s.memberOf) {
		const first = new Map();
		for (const m of [...s.memberOf].sort((a, b) => (a.from ?? "~").localeCompare(b.from ?? "~"))) if (!first.has(m.wd)) first.set(m.wd, m);
		s.memberOf = [...first.values()];
	}
const rulerChunks = new Map(); // top region -> { polityId: rulers[] }
for (const s of sources) {
	const sp = span(s.from, s.to);
	if (sp.t !== null && sp.t < sp.f) {
		report.dropped.push(`${s.id}: ends before it starts (${s.from} .. ${s.to})`);
		continue;
	}
	// predecessors, from both directions of the succession links
	const after = new Set();
	for (const r of s.rel ?? []) if ((r.type === "replaces" || r.type === "follows") && byWd.has(r.wd)) after.add(byWd.get(r.wd).id);
	for (const o of sources) for (const r of o.rel ?? []) if ((r.type === "replacedBy" || r.type === "followedBy") && r.wd === s.wd) after.add(o.id);
	after.delete(s.id);

	const rulers = buildRulers(s, sp);
	const chunk = topOf(s.regions[0]);
	polities.push({
		id: s.id,
		name: s.name,
		wiki: s.wiki,
		...(s.nominalTo && { nominalTo: s.nominalTo }), // an override cut the polity to its real end, the name lasted until then (Castile 1230, "in name" 1833)
		wd: s.wd,
		imp: s.importance,
		...sp,
		regions: s.regions,
		...(after.size && { after: [...after].sort() }),
		...(rulers.length && { rc: chunk }),
		// folded periods (Francoist Spain in Spain), kept for display later
		...(s.periods && { periods: s.periods.map((per) => ({ ...per, ...span(per.from, per.to) })).sort((a, b) => a.f - b.f) }),
		// leagues, alliances, confederations (and polities we have) it belonged to - `id` when the organisation is one of ours
		...(s.memberOf?.some((m) => keptMembership(s, m)) && {
			memberOf: s.memberOf.filter((m) => keptMembership(s, m)).map((m) => ({ ...(byWd.has(m.wd) ? { id: byWd.get(m.wd).id } : { name: m.name, ...(m.wiki && { wiki: m.wiki }) }), wd: m.wd, ...(m.from && { from: m.from }), ...(m.to && { to: m.to }) })),
		}),
	});
	if (rulers.length) (rulerChunks.get(chunk) ?? rulerChunks.set(chunk, {}).get(chunk))[s.id] = rulers;
}
polities.sort((a, b) => a.f - b.f || a.id.localeCompare(b.id));

function buildRulers(s, sp) {
	// Wikipedia lists often cover more than the polity (all presidents of Czechoslovakia): there only overlapping terms count
	const bounds = (r) => (r.wp ? [sp.f, sp.t ?? NOW] : [sp.f - RULER_SLACK, (sp.t ?? NOW) + RULER_SLACK]);
	const seen = new Set();
	const terms = (s.rulers ?? [])
		.filter((r) => r.from)
		.filter((r) => !seen.has(`${r.wd}|${r.office}|${r.from}`) && seen.add(`${r.wd}|${r.office}|${r.from}`))
		.map((r) => ({ ...r, f: parseDate(r.from).y }))
		.sort((a, b) => a.f - b.f);
	report.rulersDropped += (s.rulers?.length ?? 0) - terms.length;
	const out = [];
	for (let [i, r] of terms.entries()) {
		let to = r.to;
		if (!to) {
			// no end: until the next holder of the same office, else (last holder) until the polity ends
			const next = terms.slice(i + 1).find((n) => n.office === r.office && n.f > r.f);
			to = next ? next.from : s.to;
			if (to) report.rulersEndInferred++;
		}
		const rs = span(r.from, to);
		const [lo, hi] = bounds(r);
		const end = rs.t ?? hi;
		if (end < lo || rs.f > hi || end < rs.f) {
			report.rulersDropped++; // outside the polity (shared office) or broken dates
			continue;
		}
		// the same person again (several office items, re-dated terms): merge overlapping or adjacent terms
		const prev = out.findLast((o) => o.wd === r.wd);
		if (prev && rs.f <= (prev.t ?? Infinity) + 1) {
			if (prev.t !== null && (rs.t === null || rs.t > prev.t)) Object.assign(prev, { to: rs.to, t: rs.t, tf: rs.tf });
			report.rulersMerged++;
			continue;
		}
		// a merged Wikipedia term of a Wikidata ruler takes the Wikidata name and life dates
		if (r.wp) r = { ...r, ...terms.find((t) => !t.wp && t.wd === r.wd), from: r.from, f: r.f };
		// where it came from, for the curation view: a folded period or moved from another polity, the Wikipedia layer, an override
		const origin = { ...(r.via && { via: r.via }), ...(r.fix ? { src: "fix" } : r.wp ? { src: "wp" } : {}) };
		out.push({ wd: r.wd, name: r.name, ...(r.wiki && { wiki: r.wiki }), ...(r.importance && { imp: r.importance }), ...(r.born && { born: r.born }), ...(r.died && { died: r.died }), ...origin, ...rs });
	}
	return out;
}

// events: kept when one of the emitted polities takes part, participants not emitted are dropped
const MIN_EVENT_IMPORTANCE = 10; // the app filters further ("detail": 30 / 20 / 10)
const emitted = new Set(polities.map((p) => p.id));
const events = [];
const byId = new Map(polities.map((p) => [p.id, p]));
const redirected = (id, y) => {
	const r = redirects.get(id);
	if (!r) return null;
	const to = r.to.map((t) => byId.get(t)).filter(Boolean);
	const hit = to.find((p) => p.f - (p.ff ?? 0) / 2 <= y && y < (p.t ?? Infinity) + (p.tf ?? 0) / 2);
	if (!hit) report.redirectMissed = [...(report.redirectMissed ?? []), `${id} at ${y.toFixed(0)}`];
	return hit?.id ?? id;
};
// a participant whose bar doesn't reach the event (Wikidata gives the Gothic War of 376-382 to Byzantium, from 395; our
// restart puts France's start at 1792): the predecessor (event before the bar) or successor (after it) existing at the
// event's date takes its place, the one closest in time if several do. none -> the participant is dropped. both are
// logged in the report: mostly missing succession links, to fix in overrides (and on Wikidata)
const successors = new Map();
for (const p of polities) for (const a of p.after ?? []) successors.set(a, [...(successors.get(a) ?? []), p.id]);
const barFrom = (p) => p.f - (p.ff ?? 0) / 2;
const barTo = (p) => (p.t ?? NOW) + (p.tf ?? 0) / 2;
const inTime = (id, e, sp) => {
	const p = byId.get(id);
	const end = sp.t ?? sp.f;
	const before = end < barFrom(p) - 1;
	if (!before && sp.f <= barTo(p) + 1) return id;
	const y = before ? end : sp.f; // a war ending before the bar, or starting after it
	const near = (before ? (p.after ?? []) : (successors.get(id) ?? []))
		.map((x) => byId.get(x))
		.filter((q) => q && barFrom(q) <= y + 1 && y - 1 <= barTo(q))
		.sort((a, b) => (before ? barFrom(b) - barFrom(a) : barTo(a) - barTo(b)));
	const to = near[0]?.id;
	(report.eventsMoved ??= []).push(`${e.name} (${e.from}): ${id} -> ${to ?? "dropped"}`);
	return to;
};
for (const f of await readDir("data/wd-events/"))
	for (const e of await readJson(`data/wd-events/${f}`)) {
		if (e.importance < MIN_EVENT_IMPORTANCE) continue;
		const sp = span(e.from, e.to);
		const parts = [...new Set(e.parts.map((id) => redirected(id, sp.f) ?? folded.get(id)?.id ?? id).filter((id) => emitted.has(id)).map((id) => inTime(id, e, sp)).filter(Boolean))];
		if (!parts.length) continue;
		if (sp.t !== null && sp.t < sp.f) continue;
		events.push({ id: e.wd, name: e.name, ...(e.wiki && { wiki: e.wiki }), imp: e.importance, kind: e.kind, f: sp.f, ff: sp.ff, ...(sp.t !== null && { t: sp.t, tf: sp.tf }), parts, ...(e.partOf && { of: e.partOf[0] }) });
	}
events.sort((a, b) => a.f - b.f);

// the time axes: era-defining wars and key dates, hand-curated
const axisSrc = await readJson("data/curated/axis.json");
const axis = {
	eras: axisSrc.eras.map((e) => ({ name: e.name, wiki: e.wiki, ...span(e.from, e.to) })),
	dates: axisSrc.dates.map((d) => ({ label: d.label, name: d.name, wiki: d.wiki, ...span(d.at, null) })),
};

// write: hashed immutable chunks + an uncached manifest pointing at them
const OUT = new URL("public/data/", root);
// clear the old files but keep the folder (the dev server stops serving a re-created public/ subfolder)
await mkdir(OUT, { recursive: true });
for (const f of await readdir(OUT)) await rm(new URL(f, OUT));
const emit = async (name, data) => {
	const body = JSON.stringify(data);
	const file = `${name}.${createHash("sha256").update(body).digest("hex").slice(0, 10)}.json`;
	await writeFile(new URL(file, OUT), body);
	return [file, body.length];
};
const sizes = {};
const [polFile, polSize] = await emit("polities", polities);
sizes[polFile] = polSize;
const [evFile, evSize] = await emit("events", events);
sizes[evFile] = evSize;
const rulers = {};
for (const [chunk, data] of [...rulerChunks].sort()) {
	const [file, size] = await emit(`rulers.${chunk}`, data);
	rulers[chunk] = file;
	sizes[file] = size;
}
const regionsOut = regions.map(({ id, name, hue, children }) => ({ id, name, hue, children: children.map(({ id, name }) => ({ id, name })) }));
await writeFile(new URL("manifest.json", OUT), JSON.stringify({ v: 1, built: new Date().toISOString(), regions: regionsOut, polities: polFile, rulers, events: evFile, axis }));
await writeFile(new URL(".cache/build-report.json", root), JSON.stringify(report, null, 1));

const nRulers = [...rulerChunks.values()].reduce((n, c) => n + Object.values(c).reduce((m, r) => m + r.length, 0), 0);
console.log(`importance >= ${MIN_IMPORTANCE}: ${polities.length} polities, ${polities.filter((p) => p.rc).length} with rulers, ${nRulers} ruler terms, ${events.length} events`);
console.log(`  event participants outside their bar: ${report.eventsMoved?.filter((l) => !l.endsWith("dropped")).length ?? 0} moved to a predecessor/successor, ${report.eventsMoved?.filter((l) => l.endsWith("dropped")).length ?? 0} dropped (eventsMoved in the report)`);
console.log(`  dropped polities: ${report.dropped.length}, ruler terms dropped: ${report.rulersDropped}, ends inferred: ${report.rulersEndInferred}, merged: ${report.rulersMerged} (see .cache/build-report.json)`);
for (const w of wpLost) console.warn(`  warning: ${w}`);
for (const [f, n] of Object.entries(sizes)) console.log(`  ${f}  ${(n / 1024).toFixed(0)} KB`);

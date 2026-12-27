// step 2: ruler fixes, periods folded into their polity, current states that start later than Wikidata says
import { parseDate } from "../lib.mjs";
import { report } from "./common.mjs";
import { BACK, FORWARD } from "./ended.mjs";

/** "unlink": ["<Q id>"] in an override: that polity was no successor of this one (lost territory, a mix-up), the fetched link goes,
 * whichever side it comes from; the opposite direction stays (a republic and the coup that interrupted it). before everything
 * else, as a wrong predecessor also moves a current state's start (Andorra) */
export function unlink(sources) {
	const drop = (s, types, wd) => {
		const n = s?.rel?.length ?? 0;
		if (n) s.rel = s.rel.filter((r) => !(types.includes(r.type) && r.wd === wd));
		return n - (s?.rel?.length ?? 0);
	};
	for (const s of sources)
		for (const wd of s.unlink ?? []) {
			const other = sources.find((o) => o.wd === wd);
			if (!(drop(s, FORWARD, wd) + drop(other, BACK, s.wd))) console.warn(`  warning: ${s.id}: unlink matches no successor: ${wd}`);
		}
}

/** changes `sources` in place -> { folded: period id -> its polity, byWd: Wikidata id (periods too) -> polity } */
export function curate({ sources, overrides, wpSources }) {
	unlink(sources);
	// ruler fixes in an override, applied to the track as shown (after the periods fold in, a period's own before it does): "rulerFixes": { "drop": [...],
	// "move": { key: "<polity id>" }, "add": [{ name, from, to?, wd?, wiki?, why? }] }. a key is a Wikidata id (safer, labels
	// change), the name as shown, or "via:<period id>" for all rulers a folded period brought (the Convention's presidents),
	// or "office:<Q id>" for all holders of an office that isn't the polity's own (Danzig's is just "governor")
	const fixMatches = (r, key) => r.wd === key || r.name === key || (key.startsWith("via:") && r.viaId === key.slice(4)) || (key.startsWith("office:") && r.office === key.slice(7));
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
		if (of && !parent && /^Q\d+$/.test(of)) console.warn(`  warning: ${s.id}: periodOf takes the polity's id, not its Q id: ${of}`);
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
	return { folded, byWd };
}

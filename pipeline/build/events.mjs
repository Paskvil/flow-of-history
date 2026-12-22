// step 4: events, with their participants moved to the polity that existed at the time
import { NOW, readDir, readJson, report, span } from "./common.mjs";

const MIN_EVENT_IMPORTANCE = 10; // the app filters further ("detail": 30 / 20 / 10)

/** kept when one of the emitted polities takes part, participants not emitted are dropped */
export async function buildEvents({ polities, folded, redirects }) {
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
	return events;
}

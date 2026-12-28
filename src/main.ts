import "paskvil-design/fonts.css";
import "paskvil-design/tokens.css";
import "./style.css";

import { endOf, eventDates, formatDate, formatYear, loadData, loadEvents, loadRulers, type AxisItem, type HistEvent, type Membership, type Polity, type Ruler } from "./data";
import { clusters, layout, topRegion } from "./layout";
import { buildIndex, search, type Entry } from "./search";
import { dateRange, MAX_PPY, Timeline, type Hit } from "./timeline";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) => {
	const e: HTMLElementTagNameMap[K] = Object.assign(document.createElement(tag), props);
	e.append(...kids);
	return e;
};

const { manifest, polities, byId } = await loadData();
const regions = manifest.regions;
const hues = new Map(regions.map((r) => [r.id, r.hue ?? 0]));
const leaves = regions.flatMap((r) => r.children ?? []);
// regions: a link's "r" wins (no "r" in a link = all), else the last visit's choice, else (first visit) Europe only
const REGIONS_KEY = "flow-of-history.regions";
const stored = (() => {
	try {
		return JSON.parse(localStorage.getItem(REGIONS_KEY) ?? "null") as string[] | null;
	} catch {
		return null;
	}
})();
const checked = new Set(
	location.hash.length > 1 ? leaves.map((l) => l.id) : (stored?.filter((id) => leaves.some((l) => l.id === id)) ?? leaves.filter((l) => l.id.startsWith("europe.")).map((l) => l.id)),
);
let pins: string[] = []; // polities whose cluster is pinned

// detail: minimum number of Wikipedia languages; "with rulers" hides polities without any (concepts like "Yugoslavia")
const DETAIL = { major: 50, more: 30, all: 10 } as const;
let detail: number = DETAIL.major;
let withRulers = false;
// time range: only polities overlapping it are laid out (the chart is right-heavy - "what was there in the 12th century?")
const NOW_YEAR = new Date().getFullYear();
/** rounds a year in historical numbering, so BC years come out as "500 BC", not "501 BC" (astronomical -500) */
const roundYear = (y: number, step: number, how = Math.round) => (y > 0 ? how(y / step) * step : 1 - how((1 - y) / step) * step);
const FIRST_YEAR = roundYear(Math.min(...polities.map((p) => p.f - p.ff / 2)), 100, Math.ceil);
let range: [number, number] = [FIRST_YEAR, NOW_YEAR];
const fullRange = () => range[0] <= FIRST_YEAR && range[1] >= NOW_YEAR;

// --- URL state: #from=..&to=..&r=leaf,leaf&pin=id,id&p=polity&y=year ---------------
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.has("r")) {
	checked.clear();
	for (const id of hash.get("r")!.split(",")) if (leaves.some((l) => l.id === id)) checked.add(id);
}
if (hash.has("pin")) pins = hash.get("pin")!.split(",").filter((id) => byId.has(id));
if (hash.has("d")) detail = Number(hash.get("d")) || DETAIL.major;
withRulers = hash.get("wr") === "1";
if (hash.has("tr")) {
	const [a, b] = hash.get("tr")!.split(",").map(Number);
	if (a < b) range = [Math.max(a, FIRST_YEAR), Math.min(b, NOW_YEAR)];
}

const timeline = new Timeline($("#timeline"), $("#tip"), {
	hue: (p) => hues.get(topRegion(p)) ?? 0,
	onClick,
	onView: () => saveHash(),
	onAxis,
});
if (manifest.axis) timeline.axis = manifest.axis;
timeline.partName = (id) => byId.get(id)?.name ?? id;

let saveTimer = 0;
let selected: string | null = null;
// curation mode (`c`, `#cur=1`): Wikidata ids and where each ruler came from, for writing overrides
let curating = new URLSearchParams(location.hash.slice(1)).get("cur") === "1";

/** a Wikidata id: click copies it, ctrl/middle click opens it on Wikidata. local ids (`wp:`, `fix:`) aren't shown */
function qid(id: string | undefined) {
	if (!curating || !id || !/^Q\d+$/.test(id)) return "";
	const a = el("a", { className: "qid", href: `https://www.wikidata.org/wiki/${id}`, title: "click: copy, ctrl+click: Wikidata", textContent: id });
	a.addEventListener("click", (e) => {
		if (e.ctrlKey || e.metaKey) return;
		e.preventDefault();
		navigator.clipboard.writeText(id);
		a.textContent = "copied";
		setTimeout(() => (a.textContent = id), 800);
	});
	return a;
}
/** "during SFR Yugoslavia" (the folded period it came through) - and in the curation view its source: "wp", "fix" */
const origin = (r: Ruler) => [r.via && `during ${r.via}`, curating && r.src].filter(Boolean).join(", ");

function saveHash() {
	clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => {
		const [a, b] = timeline.range;
		const digits = timeline.ppy > 10 ? 2 : 0;
		const h = new URLSearchParams({ from: a.toFixed(digits), to: b.toFixed(digits) });
		if (checked.size !== leaves.length) h.set("r", [...checked].join(","));
		try {
			localStorage.setItem(REGIONS_KEY, JSON.stringify([...checked]));
		} catch {} // private mode, storage off: the hash still holds it
		if (pins.length) h.set("pin", pins.join(","));
		if (detail !== DETAIL.major) h.set("d", String(detail));
		if (withRulers) h.set("wr", "1");
		if (!fullRange()) h.set("tr", range.join(","));
		if (selected) h.set("p", selected);
		if (focused) h.set("ev", focused.id);
		if (timeline.pinnedYear !== null) h.set("y", timeline.pinnedYear.toFixed(2));
		if (curating) h.set("cur", "1");
		history.replaceState(null, "", "#" + h.toString().replaceAll("%2C", ","));
	}, 250);
}

// --- filters -------------------------------------------------------------------
/** passes detail, "with rulers" and the time range (regions aside) */
const passes = (p: Polity) => p.imp >= detail && (!withRulers || !!p.rc) && endOf(p) + (p.tf ?? 0) / 2 >= range[0] && p.f - p.ff / 2 <= range[1];
const visible = (p: Polity) => passes(p) && p.regions.some((r) => checked.has(r));
const count = (leaf: string) => polities.filter((p) => p.regions.includes(leaf) && passes(p)).length;

/** the clusters at this level of detail, whatever regions are checked: a pin stays when its region is unchecked */
let clusterOf = new Map<string, Polity[]>();
/** what pinning a polity pins: its cluster, or only itself if the filters hide it */
const pinOf = (id: string) => clusterOf.get(id) ?? [byId.get(id)!];

function relayout() {
	clusterOf = new Map();
	for (const r of regions)
		for (const c of clusters(polities.filter((p) => topRegion(p) === r.id && passes(p)))) for (const p of c) clusterOf.set(p.id, c);
	timeline.setLayout(layout(polities, regions, visible, pins.map(pinOf)));
	// rulers of every top region with something checked, and of everything pinned
	const chunks = new Set(regions.filter((r) => r.children?.some((c) => checked.has(c.id))).map((r) => r.id));
	for (const id of pinned()) if (byId.get(id)!.rc) chunks.add(byId.get(id)!.rc!);
	for (const c of chunks) if (manifest.rulers[c]) loadRulers(manifest, c, byId).then(() => timeline.redraw());
	syncCounts();
	syncEvents();
	saveHash();
}

// --- events: the selected polity's, and those between pinned polities -----------------
// detail major / more / all -> events with 30 / 20 / 10 Wikipedia languages
const EVENT_DETAIL: Record<number, number> = { [DETAIL.major]: 30, [DETAIL.more]: 20, [DETAIL.all]: 10 };
let events: HistEvent[] | null = null;
const evById = new Map<string, HistEvent>();
let focused: HistEvent | null = null; // the event in the panel
const eventsOf = (p: Polity) => (events ?? []).filter((e) => e.parts.includes(p.id) && e.imp >= EVENT_DETAIL[detail]);

function syncEvents() {
	if (!events) {
		if (selected || pins.length)
			loadEvents(manifest).then((list) => {
				if (events) return;
				events = list;
				for (const e of list) evById.set(e.id, e);
				syncEvents();
				if (selected && !focused && !panel.hidden) showPolity(byId.get(selected)!, undefined, true); // adds the events list
			});
		return;
	}
	const min = EVENT_DETAIL[detail];
	const pin = pinned();
	const shown = events.filter(
		(e) => e === focused || (e.imp >= min && ((selected && e.parts.includes(selected)) || e.parts.filter((id) => pin.has(id)).length >= 2)),
	);
	timeline.focusEvent = focused;
	timeline.setEvents(shown);
}

let syncFilters = () => {};
const counters: (() => void)[] = [];
const syncCounts = () => counters.forEach((f) => f());
function buildFilters() {
	const box = $("#filters");
	box.innerHTML = "";
	const sync: (() => void)[] = [];
	for (const r of regions) {
		const kids = r.children ?? [];
		const all = el("input", { type: "checkbox" });
		all.addEventListener("change", () => {
			for (const k of kids) all.checked ? checked.add(k.id) : checked.delete(k.id);
			syncFilters();
			relayout();
		});
		const syncAll = () => {
			const n = kids.filter((k) => checked.has(k.id)).length;
			all.checked = n === kids.length;
			all.indeterminate = n > 0 && n < kids.length;
		};
		sync.push(syncAll);
		const list = el("ul", { id: `sub-${r.id}`, hidden: true }); // collapsed on every load
		for (const k of kids) {
			const cb = el("input", { type: "checkbox", checked: checked.has(k.id) });
			cb.addEventListener("change", () => {
				cb.checked ? checked.add(k.id) : checked.delete(k.id);
				syncAll();
				relayout();
			});
			sync.push(() => (cb.checked = checked.has(k.id)));
			const n = el("small");
			counters.push(() => (n.textContent = String(count(k.id))));
			list.append(el("li", {}, el("label", {}, cb, el("span", { textContent: k.name }), n)));
		}
		const swatch = el("i", { className: "swatch" });
		swatch.style.background = `hsl(${r.hue} 34% 35%)`;
		const total = el("small");
		counters.push(() => (total.textContent = String(polities.filter((p) => passes(p) && kids.some((k) => p.regions.includes(k.id))).length)));
		const fold = el("button", { className: "fold", type: "button", title: `show or hide the parts of ${r.name}` }, total);
		fold.setAttribute("aria-controls", list.id);
		fold.setAttribute("aria-expanded", "false");
		fold.addEventListener("click", () => {
			list.hidden = !list.hidden;
			fold.setAttribute("aria-expanded", String(!list.hidden));
		});
		const top = el("label", { className: "top" }, all, swatch, el("span", { textContent: r.name }));
		box.append(el("section", {}, el("div", { className: "head" }, top, fold), list));
	}
	syncFilters = () => sync.forEach((f) => f());
	syncFilters();
}

// --- pinned clusters -------------------------------------------------------------
const pinned = () => new Set(pins.flatMap((id) => pinOf(id).map((q) => q.id)));
const isPinned = (p: Polity) => pinned().has(p.id);

function togglePin(p: Polity) {
	if (isPinned(p)) pins = pins.filter((id) => !pinOf(id).includes(p));
	else pins.push(p.id);
	relayout();
	if (selected) showPolity(byId.get(selected)!, undefined, true);
}

// --- info panel ------------------------------------------------------------------
const panel = $("#panel");
const panelBody = $("#panel-body");
$("#panel-close").addEventListener("click", closePanel);

function closePanel() {
	panel.hidden = true;
	selected = null;
	focused = null;
	syncEvents();
	timeline.highlight = null;
	timeline.pinnedYear = null;
	timeline.redraw();
	saveHash();
}

const wikiUrl = (title: string) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;
const wikiLink = (title?: string) => (title ? el("a", { href: wikiUrl(title), target: "_blank", rel: "noopener", textContent: "wikipedia\u00a0↗" }) : "");
const action = (text: string, fn: () => void) => {
	const a = el("a", { href: "#", textContent: text });
	a.addEventListener("click", (e) => {
		e.preventDefault();
		fn();
	});
	return a;
};
const polityLink = (p: Polity) =>
	action(p.name, () => {
		showPolity(p);
		timeline.reveal(p);
	});

function onClick(hit: Hit | null, year: number, e: MouseEvent) {
	if (timeline.onPinnedLabel(e.offsetX, e.offsetY)) { // drawn over the band, so it wins over a bar under it
		pins = [];
		relayout();
		return;
	}
	if (hit && (e.ctrlKey || e.metaKey || e.button === 1)) {
		const title = hit.event ? hit.event.wiki : (hit.ruler?.wiki ?? hit.polity.wiki);
		if (title) window.open(wikiUrl(title), "_blank", "noopener");
		else if (hit.event) window.open(`https://www.wikidata.org/wiki/${hit.event.id}`, "_blank", "noopener");
		return;
	}
	if (hit?.events) {
		// a badge of several events: zoom in until they separate - too close for that (same month or so)? also list the year
		const ys = hit.events.map((x) => x.f);
		const [a, b] = [Math.min(...ys), Math.max(...ys)];
		const pad = Math.max(b - a, 2);
		timeline.show(a - pad, b + pad);
		if ((b - a) * MAX_PPY < 16) showYear((a + b) / 2);
	} else if (hit?.event) showEvent(hit.event);
	else if (hit && e.shiftKey) togglePin(hit.polity);
	else if (hit?.ruler) ensureIndex().then(() => showPolity(hit.polity, hit.ruler)); // a ruler's reigns can be in any chunk
	else if (hit) showPolity(hit.polity);
	else showYear(year);
}

/** an era: its event panel if we have it, else Wikipedia. a key date: who was there that year. ctrl/middle: Wikipedia */
function onAxis(item: AxisItem, e: MouseEvent) {
	const wiki = () => window.open(wikiUrl(item.wiki), "_blank", "noopener");
	if (e.ctrlKey || e.metaKey || e.button === 1) return wiki();
	if ("label" in item) return showYear(item.f);
	loadEvents(manifest).then((list) => {
		const ev = list.find((x) => x.wiki === item.wiki);
		if (!ev) return wiki();
		if (!events) {
			events = list;
			for (const x of list) evById.set(x.id, x);
		}
		showEvent(ev);
	});
}

/** names that read wrong without an article: "conquered by the Mongol Empire", but "by Han" */
const THE = /\b(empire|dynasty|republic|kingdom|khaganate|khanate|horde|union|confederation|confederacy|league|order|sultanate|caliphate|emirate|shogunate|duchy|principality|commonwealth|state)\b/i;

function showPolity(p: Polity, ruler?: Ruler, keepYear = false) {
	selected = p.id;
	focused = null;
	syncEvents();
	timeline.highlight = p.id;
	if (!keepYear) timeline.pinnedYear = null;
	const succ = polities.filter((q) => q.after?.includes(p.id));
	const pred = (p.after ?? []).map((id) => byId.get(id)!).filter(Boolean);
	const parts: (Node | string)[] = [];
	if (ruler) parts.push(rulerSection(ruler));
	parts.push(
		el("h2", {}, p.name, qid(p.wd)),
		el("p", { className: "dates", textContent: dateRange(p) }),
		p.nominalTo ? el("p", { className: "dates nominal", textContent: `in name until ${formatDate(p.nominalTo)}` }) : "",
		el("p", { className: "links" }, wikiLink(p.wiki), action(isPinned(p) ? "unpin group" : "pin group", () => togglePin(p))),
	);
	if (pred.length) parts.push(el("p", { className: "rel" }, "preceded by: ", ...join(pred.map(polityLink))));
	if (succ.length) parts.push(el("p", { className: "rel" }, "succeeded by: ", ...join(succ.map(polityLink))));
	if (p.ended) {
		const by = p.ended.by ? byId.get(p.ended.by) : undefined;
		parts.push(el("p", { className: "rel" }, `ended: ${p.ended.how}`, ...(by ? [` by ${THE.test(by.name) ? "the " : ""}`, polityLink(by)] : []), p.ended.note ? ` (${p.ended.note})` : ""));
	}
	for (const how of ["conquered", "annexed"] as const) {
		const lost = polities.filter((q) => q.ended?.by === p.id && q.ended.how === how).sort((a, b) => endOf(a) - endOf(b));
		if (lost.length) parts.push(el("p", { className: "rel" }, `${how}: `, ...join(lost.map((q) => el("span", {}, polityLink(q), ` (${formatYear(Math.floor(endOf(q)))})`)))));
	}
	if (p.periods?.length) {
		const list = el("ul", { className: "members" });
		for (const per of p.periods) {
			const name = per.wiki ? el("a", { href: wikiUrl(per.wiki), target: "_blank", rel: "noopener", textContent: `${per.name}\u00a0↗` }) : per.name;
			list.append(el("li", {}, el("span", {}, name, qid(per.wd)), el("small", { textContent: `${formatDate(per.from)} – ${formatDate(per.to ?? null)}` })));
		}
		parts.push(el("h4", { textContent: `periods (${p.periods.length})` }), capped(list));
	}
	if (p.memberOf?.length) {
		const list = el("ul", { className: "members" });
		for (const m of p.memberOf) {
			const org = m.id ? byId.get(m.id) : undefined;
			const name = org ? polityLink(org) : m.wiki ? el("a", { href: wikiUrl(m.wiki), target: "_blank", rel: "noopener", textContent: `${m.name}\u00a0↗` }) : (m.name ?? m.wd);
			list.append(el("li", {}, name, el("small", { textContent: membershipDates(m) })));
		}
		parts.push(el("h4", { textContent: "member of" }), capped(list));
	}
	const members = polities.filter((q) => q.memberOf?.some((m) => m.wd === p.wd)).sort((a, b) => a.f - b.f);
	if (members.length) {
		const list = el("ul", { className: "members" });
		for (const q of members) list.append(el("li", {}, polityLink(q), el("small", { textContent: membershipDates(q.memberOf!.find((m) => m.wd === p.wd)!) })));
		parts.push(el("h4", { textContent: `members (${members.length})` }), capped(list));
	}
	if (p.rulers?.length) {
		const list = el("ol", { className: "rulers" });
		for (const r of p.rulers) {
			const from = origin(r);
			const li = el("li", {}, el("span", {}, r.name, qid(r.wd), from ? el("em", { className: "origin", textContent: from }) : ""), el("small", { textContent: dateRange(r) }));
			if (r === ruler) li.className = "current";
			list.append(li);
		}
		parts.push(el("h4", { textContent: `rulers (${p.rulers.length})` }), capped(list));
	}
	const evs = eventsOf(p).sort((a, b) => a.f - b.f);
	const wars = evs.filter((e) => e.kind === "war");
	const rest = evs.filter((e) => e.kind !== "war");
	if (wars.length) parts.push(el("h4", { textContent: `wars (${wars.length})` }), eventList(wars));
	if (rest.length) parts.push(el("h4", { textContent: `battles, sieges, treaties (${rest.length})` }), eventList(rest));
	openPanel(parts);
}

/** "1806 – 1813", "from 1815", "" (Wikidata often has no dates on a membership) */
function membershipDates(m: Membership) {
	const y = (s: string) => formatDate(s.replace(/^(-?\d+)-\d\d(-\d\d)?/, "$1")); // years are enough here ("-50" stays 51 BC)
	if (m.from && m.to) return `${y(m.from)} – ${y(m.to)}`;
	if (m.from) return `from ${y(m.from)}`;
	if (m.to) return `until ${y(m.to)}`;
	return "";
}

function eventList(evs: HistEvent[]) {
	const list = el("ol", { className: "events" });
	for (const e of evs) list.append(el("li", { className: e === focused ? "current" : "" }, eventLink(e), el("small", { textContent: `${e.kind} · ${eventDates(e)}` })));
	return capped(list);
}

/** shows the first `n` items and a "+ show N more" / "− show less" row (open from the start if the current item is further down) */
function capped(list: HTMLElement, n = 5) {
	const items = [...list.children] as HTMLElement[];
	if (items.length <= n + 1) return list;
	const link = el("a", { href: "#" });
	const set = (open: boolean) => {
		items.forEach((li, i) => (li.hidden = !open && i >= n));
		link.textContent = open ? "− show less" : `+ show ${items.length - n} more`;
	};
	link.addEventListener("click", (e) => {
		e.preventDefault();
		set(items[n].hidden === true);
	});
	list.append(el("li", { className: "more" }, link));
	set(items.findIndex((li) => li.classList.contains("current")) >= n);
	return list;
}

/** zooms to the event (with some context) and opens it */
const eventLink = (e: HistEvent) =>
	action(e.name, () => {
		const span = Math.max((e.t ?? e.f) - e.f, 1);
		const [a, b] = timeline.range;
		if (e.f < a || (e.t ?? e.f) > b || b - a > span * 40) timeline.show(e.f - Math.max(span, 10), (e.t ?? e.f) + Math.max(span, 10));
		showEvent(e);
	});

/** an event: kind, dates, participants, the war it's part of (or the battles of a war) */
function showEvent(e: HistEvent) {
	focused = e;
	syncEvents();
	const of = e.of ? evById.get(e.of) : undefined;
	const sub = (events ?? []).filter((x) => x.of === e.id && x.imp >= EVENT_DETAIL[detail]).sort((a, b) => a.f - b.f);
	const back = selected ? byId.get(selected)! : null;
	const parts: (Node | string)[] = [
		el("h2", { textContent: e.name }),
		el("p", { className: "dates", textContent: `${e.kind} · ${eventDates(e)}` }),
		el(
			"p",
			{ className: "links" },
			e.wiki ? wikiLink(e.wiki) : el("a", { href: `https://www.wikidata.org/wiki/${e.id}`, target: "_blank", rel: "noopener", textContent: "wikidata\u00a0↗" }),
			back ? action(`← ${back.name}`, () => showPolity(back, undefined, true)) : "",
		),
		el("p", { className: "rel" }, "participants: ", ...join(e.parts.map((id) => polityLink(byId.get(id)!)))),
		el("p", { className: "note", textContent: "Wikidata lists participants without sides" }),
	];
	if (of) parts.push(el("p", { className: "rel" }, "part of: ", eventLink(of)));
	if (sub.length) parts.push(el("h4", { textContent: `battles, sieges, treaties (${sub.length})` }), eventList(sub));
	openPanel(parts);
}

/** a ruler: life dates, every polity they ruled (from all loaded chunks) with the years */
function rulerSection(ruler: Ruler) {
	const life = ruler.born || ruler.died ? `${ruler.born ? formatDate(ruler.born) : "?"} – ${ruler.died ? formatDate(ruler.died) : "?"}` : "";
	const reigns = el("ul", { className: "reigns" });
	for (const p of polities)
		for (const r of p.rulers ?? [])
			if (r.wd === ruler.wd) {
				const li = el("li", {}, polityLink(p), el("small", { textContent: dateRange(r) }));
				if (r === ruler) li.className = "current";
				reigns.append(li);
			}
	return el(
		"section",
		{ className: "ruler" },
		el("h3", {}, ruler.name, qid(ruler.wd)),
		life && el("p", { className: "dates", textContent: life }),
		el("h4", { textContent: "reigned" }),
		reigns,
		el("p", { className: "links" }, wikiLink(ruler.wiki), action(`who else in ${formatYear(Math.floor(ruler.f))} →`, () => showYear(ruler.f))),
	);
}

/** who existed (and ruled) in a year, after the events of that calendar year and the wars going on in it */
function showYear(year: number) {
	selected = null;
	focused = null;
	syncEvents();
	timeline.highlight = null;
	timeline.pinnedYear = year;
	const parts: (Node | string)[] = [el("h2", { textContent: `in ${timeline.yearLabel(year)}` })];
	if (!events)
		loadEvents(manifest).then((list) => {
			if (events) return;
			events = list;
			for (const e of list) evById.set(e.id, e);
			if (timeline.pinnedYear === year && !selected && !panel.hidden) showYear(year); // now with the events
		});
	const y = Math.floor(year);
	const inYear = (events ?? []).filter((e) => e.imp >= EVENT_DETAIL[detail] && Math.floor(e.f) <= y && y <= Math.floor(e.t ?? e.f)).sort((a, b) => a.f - b.f);
	const happened = inYear.filter((e) => e.kind !== "war");
	const wars = inYear.filter((e) => e.kind === "war");
	if (happened.length) parts.push(el("h4", { textContent: `events (${happened.length})` }), eventList(happened));
	if (wars.length) parts.push(el("h4", { textContent: `wars (${wars.length})` }), eventList(wars));
	const empty = parts.length;
	const groups = [...(timeline.layout.band ? [timeline.layout.band] : []), ...timeline.layout.groups];
	for (const g of groups) {
		const alive = g.lanes.flatMap((l) => l.polities).filter((p) => p.f - p.ff / 2 <= year && year <= endOf(p) + (p.tf ?? 0) / 2);
		if (!alive.length) continue;
		const list = el("ul", { className: "alive" });
		for (const p of alive.sort((a, b) => b.imp - a.imp)) {
			const rulers = (p.rulers ?? []).filter((r) => r.f <= year && year <= endOf(r));
			list.append(el("li", {}, polityLink(p), el("small", { textContent: rulers.map((r) => r.name).join(", ") })));
		}
		parts.push(el("h4", { textContent: `${g.region.name} (${alive.length})` }), list);
	}
	if (parts.length === empty) parts.push(el("p", { className: "dates", textContent: "nothing shown exists in this year" }));
	openPanel(parts);
}

function openPanel(parts: (Node | string)[]) {
	panelBody.replaceChildren(...parts);
	panelBody.scrollTop = 0; // new content starts at the top, else a change can go unnoticed
	panel.hidden = false;
	timeline.redraw();
	saveHash();
}

const join = (nodes: Node[]) => nodes.flatMap((n, i) => (i ? [", ", n] : [n]));

// --- search ----------------------------------------------------------------------
const q = $<HTMLInputElement>("#q");
const results = $<HTMLOListElement>("#results");
const findPolities = $<HTMLInputElement>("#find-polities");
const findRulers = $<HTMLInputElement>("#find-rulers");
let index: Entry[] | null = null;
let shown: Entry[] = [];
let active = 0;

async function ensureIndex() {
	if (index) return index;
	await Promise.all(Object.keys(manifest.rulers).map((c) => loadRulers(manifest, c, byId)));
	return (index = buildIndex(polities));
}

q.addEventListener("focus", () => ensureIndex().then(update));
q.addEventListener("input", () => ensureIndex().then(update));
q.addEventListener("keydown", (e) => {
	if (e.key === "ArrowDown" || e.key === "ArrowUp") {
		active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(shown.length, 1);
		renderResults();
	} else if (e.key === "Enter" && shown[active]) pick(shown[active]);
	else if (e.key === "Escape") {
		q.value = "";
		update();
		q.blur();
	} else return;
	e.preventDefault();
});
q.addEventListener("blur", () =>
	setTimeout(() => {
		if (document.activeElement !== q) results.hidden = true; // a click on "polities"/"rulers" gives the focus back
	}, 150),
);

$("#kinds").addEventListener("mousedown", (e) => e.preventDefault()); // keep the focus (and the list) in the search box
for (const [box, other] of [
	[findPolities, findRulers],
	[findRulers, findPolities],
])
	box.addEventListener("change", () => {
		if (!box.checked) other.checked = true; // never both off, that would find nothing
		q.focus();
		ensureIndex().then(update);
	});

function update() {
	const { top, all } = search(index ?? [], q.value, { polities: findPolities.checked, rulers: findRulers.checked });
	shown = top;
	active = 0;
	timeline.matches = new Set(all.slice(0, 500).map((e) => e.ruler ?? e.polity));
	timeline.redraw();
	renderResults();
}

function renderResults() {
	results.replaceChildren(
		...shown.map((e, i) => {
			const s = e.ruler ?? e.period ?? e.polity;
			const what = e.ruler ? e.polity.name + (e.also ? ` +${e.also}` : "") : e.period ? `period of ${e.polity.name}` : "polity";
			const pin = el("button", { className: "pin", title: "pin group", textContent: isPinned(e.polity) ? "unpin" : "pin" });
			pin.addEventListener("mousedown", (ev) => {
				ev.preventDefault(); // keep the focus (and the list) in the search box
				togglePin(e.polity);
				renderResults();
			});
			const li = el(
				"li",
				{ className: i === active ? "active" : "", title: `${e.name} · ${what}` }, // the full name when the row cuts it
				el("span", { className: "name", textContent: e.name }),
				el("small", { textContent: what }),
				el("small", { className: "when", textContent: `${formatDate(s.from)} – ${formatDate(s.to ?? null)}` }),
				pin,
			);
			li.addEventListener("mousedown", (ev) => {
				ev.preventDefault();
				pick(e);
			});
			return li;
		}),
	);
	results.hidden = !shown.length || document.activeElement !== q;
	results.querySelector(".active")?.scrollIntoView({ block: "nearest" });
}

/** jump to a search result: show its region, zoom to its span, open its panel */
function pick(e: Entry) {
	const p = e.polity;
	if (!visible(p) && !isPinned(p)) {
		// loosen whatever hides it
		if (!p.regions.some((r) => checked.has(r))) checked.add(p.regions[0]);
		if (p.imp < detail) detail = p.imp >= DETAIL.more ? DETAIL.more : DETAIL.all;
		if (withRulers && !p.rc) withRulers = false;
		if (!passes(p)) range = [FIRST_YEAR, NOW_YEAR];
		syncFilters();
		syncControls();
		relayout();
	}
	const s = e.ruler ?? e.period ?? p;
	const span = Math.max(endOf(s) - s.f, 1);
	const pad = e.ruler ? Math.max(span * 2, 15) : Math.max(span * 0.1, 10);
	timeline.show(s.f - pad, endOf(s) + pad);
	timeline.reveal(p);
	showPolity(p, e.ruler, !!e.ruler);
	if (e.ruler) timeline.pinnedYear = e.ruler.f; // the ruler's contemporaries, under the cursor line
	results.hidden = true;
	q.blur();
	timeline.redraw();
	saveHash();
}

window.addEventListener("keydown", (e) => {
	if (e.target instanceof HTMLInputElement) return;
	if (e.key === "/") {
		e.preventDefault();
		q.focus();
	} else if (e.key === "c" && !e.ctrlKey && !e.metaKey && !e.altKey) {
		curating = !curating;
		if (selected) showPolity(byId.get(selected)!, undefined, true);
		saveHash();
	} else if (e.key === "Escape") {
		if (q.value) {
			q.value = "";
			update();
		} else closePanel();
	}
});

// --- zoom buttons, start --------------------------------------------------------------
$("#zoom-in").addEventListener("click", () => timeline.zoom(1.5));
$("#zoom-out").addEventListener("click", () => timeline.zoom(1 / 1.5));
$("#zoom-all").addEventListener("click", () => {
	const [a, b] = [range[0], range[1] + (fullRange() ? 10 : 0)];
	timeline.show(a, panel.hidden ? b : a + ((b - a) * timeline.width) / timeline.freeW); // all of it left of the open panel
});
$("#page-up").addEventListener("click", () => timeline.page(-1));
$("#page-down").addEventListener("click", () => timeline.page(1));

// --- detail, "with rulers", time range -------------------------------------------------
const detailButtons = [...document.querySelectorAll<HTMLButtonElement>("#detail .seg button")];
for (const b of detailButtons)
	b.addEventListener("click", () => {
		detail = Number(b.dataset.min);
		syncControls();
		relayout();
	});
const rulersBox = $<HTMLInputElement>("#with-rulers");
rulersBox.addEventListener("change", () => {
	withRulers = rulersBox.checked;
	relayout();
});

// the slider is quadratic, so recent centuries get more of it than the BC millennia
const lo = $<HTMLInputElement>("#range-lo");
const hi = $<HTMLInputElement>("#range-hi");
const STEPS = 1000;
const toYear = (t: number) => {
	if (t <= 0) return FIRST_YEAR;
	if (t >= STEPS) return NOW_YEAR;
	const y = NOW_YEAR - (NOW_YEAR - FIRST_YEAR) * (1 - t / STEPS) ** 2;
	const snap = y < 0 ? 100 : y < 1500 ? 50 : 10;
	return roundYear(y, snap);
};
const toStep = (y: number) => Math.round(STEPS * (1 - Math.sqrt(Math.max(0, NOW_YEAR - y) / (NOW_YEAR - FIRST_YEAR))));
const rangeLabel = $("#range-label");
let rangeTimer = 0;
function onRange(e: Event) {
	let [a, b] = [Number(lo.value), Number(hi.value)];
	if (a > b - 10) e.target === lo ? (a = b - 10) : (b = a + 10); // keep the thumbs apart
	lo.value = String(a);
	hi.value = String(b);
	range = [toYear(a), toYear(b)];
	showRangeLabel();
	clearTimeout(rangeTimer);
	rangeTimer = window.setTimeout(relayout, 60);
}
lo.addEventListener("input", onRange);
hi.addEventListener("input", onRange);
$("#range-reset").addEventListener("click", () => {
	range = [FIRST_YEAR, NOW_YEAR];
	syncControls();
	relayout();
});
function showRangeLabel() {
	rangeLabel.textContent = `${formatYear(range[0])} – ${range[1] >= NOW_YEAR ? "today" : formatYear(range[1])}`;
	$("#range-reset").hidden = fullRange();
}
function syncControls() {
	for (const b of detailButtons) b.classList.toggle("on", Number(b.dataset.min) === detail);
	rulersBox.checked = withRulers;
	lo.value = String(toStep(range[0]));
	hi.value = String(toStep(range[1]));
	showRangeLabel();
}
syncControls();

timeline.minYear = FIRST_YEAR;
timeline.panelW = parseFloat(getComputedStyle(panel).width) || 0; // in px, also while hidden
buildFilters();
relayout();
const from = Number(hash.get("from"));
const to = Number(hash.get("to"));
if (hash.has("from") && hash.has("to") && to > from) timeline.show(from, to);
else timeline.show(-1200, new Date().getFullYear() + 10);
if (hash.has("p") && byId.has(hash.get("p")!)) {
	const p = byId.get(hash.get("p")!)!;
	if (p.rc) await loadRulers(manifest, p.rc, byId);
	showPolity(p, undefined, hash.has("y"));
	if (hash.has("y")) timeline.pinnedYear = Number(hash.get("y"));
} else if (hash.has("y")) showYear(Number(hash.get("y")));
if (hash.has("ev")) {
	const list = await loadEvents(manifest);
	const e = list.find((x) => x.id === hash.get("ev"));
	if (e) {
		events = list;
		for (const x of list) evById.set(x.id, x);
		showEvent(e);
	}
}

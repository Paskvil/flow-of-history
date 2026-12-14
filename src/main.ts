import "paskvil-design/fonts.css";
import "paskvil-design/tokens.css";
import "./style.css";

import { endOf, formatDate, formatYear, loadData, loadRulers, type Polity, type Ruler } from "./data";
import { layout, topRegion } from "./layout";
import { lineage } from "./lineage";
import { buildIndex, search, type Entry } from "./search";
import { dateRange, Timeline, type Hit } from "./timeline";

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
const checked = new Set(leaves.map((l) => l.id));
let pins: string[] = []; // polities whose lineage is pinned

// --- URL state: #from=..&to=..&r=leaf,leaf&pin=id,id&p=polity&y=year ---------------
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.has("r")) {
	checked.clear();
	for (const id of hash.get("r")!.split(",")) if (leaves.some((l) => l.id === id)) checked.add(id);
}
if (hash.has("pin")) pins = hash.get("pin")!.split(",").filter((id) => byId.has(id));

const timeline = new Timeline($("#timeline"), $("#tip"), {
	hue: (p) => hues.get(topRegion(p)) ?? 0,
	onClick,
	onView: () => saveHash(),
});

let saveTimer = 0;
let selected: string | null = null;
function saveHash() {
	clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => {
		const [a, b] = timeline.range;
		const digits = timeline.ppy > 10 ? 2 : 0;
		const h = new URLSearchParams({ from: a.toFixed(digits), to: b.toFixed(digits) });
		if (checked.size !== leaves.length) h.set("r", [...checked].join(","));
		if (pins.length) h.set("pin", pins.join(","));
		if (selected) h.set("p", selected);
		if (timeline.pinnedYear !== null) h.set("y", timeline.pinnedYear.toFixed(2));
		history.replaceState(null, "", "#" + h.toString().replaceAll("%2C", ","));
	}, 250);
}

// --- filters -------------------------------------------------------------------
const visible = (p: Polity) => p.regions.some((r) => checked.has(r));
const count = (leaf: string) => polities.filter((p) => p.regions.includes(leaf)).length;

function relayout() {
	timeline.setLayout(layout(polities, regions, visible, pins.map((id) => lineageOf(byId.get(id)!))));
	// rulers of every top region with something checked, and of everything pinned
	const chunks = new Set(regions.filter((r) => r.children?.some((c) => checked.has(c.id))).map((r) => r.id));
	for (const id of pinned()) if (byId.get(id)!.rc) chunks.add(byId.get(id)!.rc!);
	for (const c of chunks) if (manifest.rulers[c]) loadRulers(manifest, c, byId).then(() => timeline.redraw());
	saveHash();
}

let syncFilters = () => {};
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
		const list = el("ul");
		for (const k of kids) {
			const cb = el("input", { type: "checkbox", checked: checked.has(k.id) });
			cb.addEventListener("change", () => {
				cb.checked ? checked.add(k.id) : checked.delete(k.id);
				syncAll();
				relayout();
			});
			sync.push(() => (cb.checked = checked.has(k.id)));
			list.append(el("li", {}, el("label", {}, cb, el("span", { textContent: k.name }), el("small", { textContent: String(count(k.id)) }))));
		}
		const swatch = el("i", { className: "swatch" });
		swatch.style.background = `hsl(${r.hue} 34% 35%)`;
		box.append(el("section", {}, el("label", { className: "top" }, all, swatch, el("span", { textContent: r.name })), list));
	}
	syncFilters = () => sync.forEach((f) => f());
	syncFilters();
}

// --- pinned lineages -------------------------------------------------------------
const lineageCache = new Map<string, Polity[]>();
const lineageOf = (p: Polity) => lineageCache.get(p.id) ?? lineageCache.set(p.id, lineage(p, polities, byId)).get(p.id)!;
const pinned = () => new Set(pins.flatMap((id) => lineageOf(byId.get(id)!).map((q) => q.id)));
const isPinned = (p: Polity) => pinned().has(p.id);

function togglePin(p: Polity) {
	if (isPinned(p)) pins = pins.filter((id) => !lineageOf(byId.get(id)!).includes(p));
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
	timeline.highlight = null;
	timeline.pinnedYear = null;
	timeline.redraw();
	saveHash();
}

const wikiUrl = (title: string) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;
const wikiLink = (title?: string) => (title ? el("a", { href: wikiUrl(title), target: "_blank", rel: "noopener", textContent: "wikipedia ↗" }) : "");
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
	if (!hit && timeline.onPinnedLabel(e.offsetX, e.offsetY)) {
		pins = [];
		relayout();
		return;
	}
	if (hit && (e.ctrlKey || e.metaKey || e.button === 1)) {
		const title = hit.ruler?.wiki ?? hit.polity.wiki;
		if (title) window.open(wikiUrl(title), "_blank", "noopener");
		return;
	}
	if (hit && e.shiftKey) togglePin(hit.polity);
	else if (hit?.ruler) ensureIndex().then(() => showPolity(hit.polity, hit.ruler)); // a ruler's reigns can be in any chunk
	else if (hit) showPolity(hit.polity);
	else showYear(year);
}

function showPolity(p: Polity, ruler?: Ruler, keepYear = false) {
	selected = p.id;
	timeline.highlight = p.id;
	if (!keepYear) timeline.pinnedYear = null;
	const succ = polities.filter((q) => q.after?.includes(p.id));
	const pred = (p.after ?? []).map((id) => byId.get(id)!).filter(Boolean);
	const parts: (Node | string)[] = [];
	if (ruler) parts.push(rulerSection(ruler));
	parts.push(
		el("h2", { textContent: p.name }),
		el("p", { className: "dates", textContent: dateRange(p) }),
		el("p", { className: "links" }, wikiLink(p.wiki), action(isPinned(p) ? "unpin lineage" : "pin lineage", () => togglePin(p))),
	);
	if (pred.length) parts.push(el("p", { className: "rel" }, "preceded by: ", ...join(pred.map(polityLink))));
	if (succ.length) parts.push(el("p", { className: "rel" }, "succeeded by: ", ...join(succ.map(polityLink))));
	if (p.rulers?.length) {
		const list = el("ol", { className: "rulers" });
		for (const r of p.rulers) {
			const li = el("li", {}, el("span", { textContent: r.name }), el("small", { textContent: `${formatDate(r.from)} – ${formatDate(r.to)}` }));
			if (r === ruler) li.className = "current";
			list.append(li);
		}
		parts.push(el("h4", { textContent: `rulers (${p.rulers.length})` }), list);
		requestAnimationFrame(() => list.querySelector(".current")?.scrollIntoView({ block: "center" }));
	}
	openPanel(parts);
}

/** a ruler: life dates, every polity they ruled (from all loaded chunks) with the years */
function rulerSection(ruler: Ruler) {
	const life = ruler.born || ruler.died ? `${ruler.born ? formatDate(ruler.born) : "?"} – ${ruler.died ? formatDate(ruler.died) : "?"}` : "";
	const reigns = el("ul", { className: "reigns" });
	for (const p of polities)
		for (const r of p.rulers ?? [])
			if (r.wd === ruler.wd) {
				const li = el("li", {}, polityLink(p), el("small", { textContent: `${formatDate(r.from)} – ${formatDate(r.to)}` }));
				if (r === ruler) li.className = "current";
				reigns.append(li);
			}
	return el(
		"section",
		{ className: "ruler" },
		el("h3", { textContent: ruler.name }),
		life && el("p", { className: "dates", textContent: life }),
		el("h4", { textContent: "reigned" }),
		reigns,
		el("p", { className: "links" }, wikiLink(ruler.wiki), action(`who else in ${formatYear(Math.floor(ruler.f))} →`, () => showYear(ruler.f))),
	);
}

function showYear(year: number) {
	selected = null;
	timeline.highlight = null;
	timeline.pinnedYear = year;
	const parts: (Node | string)[] = [el("h2", { textContent: `in ${timeline.yearLabel(year)}` })];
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
	if (parts.length === 1) parts.push(el("p", { className: "dates", textContent: "nothing shown exists in this year" }));
	openPanel(parts);
}

function openPanel(parts: (Node | string)[]) {
	panelBody.replaceChildren(...parts);
	panel.hidden = false;
	timeline.redraw();
	saveHash();
}

const join = (nodes: Node[]) => nodes.flatMap((n, i) => (i ? [", ", n] : [n]));

// --- search ----------------------------------------------------------------------
const q = $<HTMLInputElement>("#q");
const results = $<HTMLOListElement>("#results");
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
q.addEventListener("blur", () => setTimeout(() => (results.hidden = true), 150));

function update() {
	const { top, all } = search(index ?? [], q.value);
	shown = top;
	active = 0;
	timeline.matches = new Set(all.slice(0, 500).map((e) => e.ruler ?? e.polity));
	timeline.redraw();
	renderResults();
}

function renderResults() {
	results.replaceChildren(
		...shown.map((e, i) => {
			const s = e.ruler ?? e.polity;
			const pin = el("button", { className: "pin", title: "pin lineage", textContent: isPinned(e.polity) ? "unpin" : "pin" });
			pin.addEventListener("mousedown", (ev) => {
				ev.preventDefault(); // keep the focus (and the list) in the search box
				togglePin(e.polity);
				renderResults();
			});
			const li = el(
				"li",
				{ className: i === active ? "active" : "" },
				el("span", { className: "name", textContent: e.name }),
				el("small", { textContent: e.ruler ? e.polity.name + (e.also ? ` +${e.also}` : "") : "polity" }),
				el("small", { className: "when", textContent: `${formatDate(s.from)} – ${formatDate(s.to)}` }),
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
		checked.add(p.regions[0]);
		syncFilters();
		relayout();
	}
	const s = e.ruler ?? p;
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
$("#zoom-all").addEventListener("click", () => timeline.show(-3000, new Date().getFullYear() + 10));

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

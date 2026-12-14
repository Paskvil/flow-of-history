import "paskvil-design/fonts.css";
import "paskvil-design/tokens.css";
import "./style.css";

import { endOf, formatDate, loadData, loadRulers, type Polity, type Ruler } from "./data";
import { layout, topRegion } from "./layout";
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

// --- URL state: #from=..&to=..&r=leaf,leaf&p=polity&y=year ----------------------
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.has("r")) {
	checked.clear();
	for (const id of hash.get("r")!.split(",")) if (leaves.some((l) => l.id === id)) checked.add(id);
}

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
		if (selected) h.set("p", selected);
		if (timeline.pinnedYear !== null) h.set("y", timeline.pinnedYear.toFixed(2));
		history.replaceState(null, "", "#" + h.toString().replaceAll("%2C", ","));
	}, 250);
}

// --- filters -------------------------------------------------------------------
const visible = (p: Polity) => p.regions.some((r) => checked.has(r));
const count = (leaf: string) => polities.filter((p) => p.regions.includes(leaf)).length;

function relayout() {
	timeline.setLayout(layout(polities, regions, visible));
	// rulers of every top region with something checked
	for (const r of regions)
		if (manifest.rulers[r.id] && r.children?.some((c) => checked.has(c.id))) loadRulers(manifest, r.id, byId).then(() => timeline.redraw());
	saveHash();
}

function buildFilters() {
	const box = $("#filters");
	box.innerHTML = "";
	const sync: (() => void)[] = [];
	for (const r of regions) {
		const kids = r.children ?? [];
		const all = el("input", { type: "checkbox" });
		all.addEventListener("change", () => {
			for (const k of kids) all.checked ? checked.add(k.id) : checked.delete(k.id);
			sync.forEach((f) => f());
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
		syncAll();
	}
}

// --- info panel ------------------------------------------------------------------
const panel = $("#panel");
const panelBody = $("#panel-body");
$("#panel-close").addEventListener("click", closePanel);
window.addEventListener("keydown", (e) => e.key === "Escape" && closePanel());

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
const polityLink = (p: Polity) => {
	const a = el("a", { href: "#", textContent: p.name });
	a.addEventListener("click", (e) => {
		e.preventDefault();
		showPolity(p);
		timeline.reveal(p);
	});
	return a;
};

function onClick(hit: Hit | null, year: number, e: MouseEvent) {
	if (hit && (e.ctrlKey || e.metaKey || e.button === 1)) {
		const title = hit.ruler?.wiki ?? hit.polity.wiki;
		if (title) window.open(wikiUrl(title), "_blank", "noopener");
		return;
	}
	if (hit) showPolity(hit.polity, hit.ruler);
	else showYear(year);
}

function showPolity(p: Polity, ruler?: Ruler) {
	selected = p.id;
	timeline.highlight = p.id;
	timeline.pinnedYear = null;
	const succ = polities.filter((q) => q.after?.includes(p.id));
	const pred = (p.after ?? []).map((id) => byId.get(id)!).filter(Boolean);
	const parts: (Node | string)[] = [];
	if (ruler) parts.push(el("section", { className: "ruler" }, el("h3", { textContent: ruler.name }), el("p", { className: "dates", textContent: dateRange(ruler) }), wikiLink(ruler.wiki)));
	parts.push(el("h2", { textContent: p.name }), el("p", { className: "dates", textContent: dateRange(p) }), wikiLink(p.wiki));
	if (pred.length) parts.push(el("p", { className: "rel" }, "after: ", ...join(pred.map(polityLink))));
	if (succ.length) parts.push(el("p", { className: "rel" }, "before: ", ...join(succ.map(polityLink))));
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

function showYear(year: number) {
	selected = null;
	timeline.highlight = null;
	timeline.pinnedYear = year;
	const parts: (Node | string)[] = [el("h2", { textContent: `in ${timeline.yearLabel(year)}` })];
	for (const g of timeline.layout.groups) {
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
	showPolity(p);
} else if (hash.has("y")) showYear(Number(hash.get("y")));


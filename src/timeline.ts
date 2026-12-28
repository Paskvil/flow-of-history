// the canvas: viewport (time <-> px), drawing, hit testing and pointer/wheel/keyboard input

import { endOf, eventDates, formatDate, formatYear, NOW, type Axis, type AxisItem, type HistEvent, type Polity, type Ruler } from "./data";
import { BAR_H, BAR_Y, groupHeight, HEADER, LANE, laneY, NAME_H, WAR_PITCH, type Group, type Layout } from "./layout";

const TICKS = 28; // the year labels
const ERAS = 16; // the era strip, between the year labels and the chart
export const AXIS = TICKS + ERAS; // height of the top and bottom axis strips
export const MAX_PPY = 100; // max zoom: px per year

export interface Hit {
	polity: Polity;
	ruler?: Ruler;
	event?: HistEvent;
	cluster?: HistEvent; // a badge of several events (style b): its first event, `events` holds them all
	events?: HistEvent[];
}

interface Pill {
	d: Axis["dates"][number];
	x: number;
	tw: number;
}

interface Marker {
	x: number;
	x1?: number; // set for a war bracket
	y: number;
	events: HistEvent[];
}

export interface Hooks {
	hue(p: Polity): number;
	onClick(hit: Hit | null, year: number, e: MouseEvent): void;
	onView(): void; // the visible range changed (for the URL)
	onAxis(item: AxisItem, e: MouseEvent): void; // an era or a key date was clicked
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class Timeline {
	x0 = 0; // year at the left edge
	ppy = 1; // px per year
	scrollY = 0;
	layout: Layout = { groups: [], band: null, laneOf: new Map(), clusterOf: new Map(), height: 0 };
	minYear = -3500; // zoom-out and pan bounds - main sets them from the data
	maxYear = Math.ceil(NOW) + 10;
	panelW = 0; // px the info panel covers when open (main sets it)
	pinnedYear: number | null = null;
	highlight: string | null = null; // polity id, e.g. from the info panel
	matches = new Set<Polity | Ruler>(); // search matches, outlined
	axis: Axis = { eras: [], dates: [] };
	private axisRects: { x0: number; x1: number; y0: number; y1: number; item: AxisItem }[] = [];
	private axisHover: AxisItem | null = null;
	focusEvent: HistEvent | null = null; // the event in the panel: its participants stay linked
	partName: (id: string) => string = (id) => id;
	private evBy = new Map<string, HistEvent[]>(); // polity id -> its events that are shown
	private bandScroll = 0;

	private ctx: CanvasRenderingContext2D;
	private w = 0;
	private h = 0;
	private mouse: { x: number; y: number } | null = null;
	private hover: Hit | null = null;
	private dirty = false;
	private textWidths = new Map<string, number>();
	private c = {
		bg: css("--prussian"),
		deep: css("--prussian-deep"),
		rule: css("--rule"),
		dim: css("--text-dim"),
		text: css("--text"),
		strong: css("--text-strong"),
		gold: css("--gold"),
	};
	private font = { name: `600 12px "Schibsted Grotesk", sans-serif`, small: `500 11px "Schibsted Grotesk", sans-serif`, ruler: `11.5px "Schibsted Grotesk", sans-serif`, badge: `700 10px "Schibsted Grotesk", sans-serif`, era: `600 10.5px "Schibsted Grotesk", sans-serif` };
	private static BAND_BG = "hsl(345 50% 7%)"; // muted burgundy at about the lightness of --prussian
	private static PINNED_LABEL = "pinned ×";

	constructor(
		private canvas: HTMLCanvasElement,
		private tip: HTMLElement,
		private hooks: Hooks,
	) {
		this.ctx = canvas.getContext("2d")!;
		new ResizeObserver(() => this.resize()).observe(canvas);
		this.resize();
		this.bindInput();
		document.fonts.ready.then(() => {
			this.textWidths.clear();
			this.redraw();
		});
	}

	// --- viewport ---------------------------------------------------------------

	get width() {
		return this.w;
	}
	X = (year: number) => (year - this.x0) * this.ppy;
	year = (x: number) => this.x0 + x / this.ppy;
	get range(): [number, number] {
		return [this.x0, this.year(this.w)];
	}
	/** the width next to the open info panel (at least half, for narrow windows) */
	get freeW() {
		return Math.max(this.w - this.panelW, this.w / 2);
	}
	/** zoomed out all the way, everything fits next to the open panel - also when it's closed, so opening it changes nothing */
	minPpy = () => this.freeW / (this.maxYear - this.minYear);

	/** height of the pinned band: all of it, up to 60% of the plot */
	get bandH() {
		const b = this.layout.band;
		return b ? Math.min(groupHeight(b), Math.round((this.h - 2 * AXIS) * 0.6)) : 0;
	}
	private get plotTop() {
		return AXIS + this.bandH;
	}
	/** screen y of the top of a group's area */
	private areaTop(g: Group) {
		return g.pinned ? AXIS - this.bandScroll : this.plotTop - this.scrollY;
	}

	/** shows the years [a, b] across the full width */
	show(a: number, b: number) {
		this.ppy = clamp(this.w / Math.max(b - a, 1e-3), this.minPpy(), MAX_PPY);
		this.x0 = (a + b) / 2 - this.w / this.ppy / 2;
		this.clampView();
	}

	/** zooms by `factor`, keeping the year under px `x` in place */
	zoom(factor: number, x = this.w / 2) {
		const at = this.year(x);
		this.ppy = clamp(this.ppy * factor, this.minPpy(), MAX_PPY);
		this.x0 = at - x / this.ppy;
		this.clampView();
	}

	/** scrolls the lanes one screen up (-1) or down (1), keeping a lane of overlap */
	page(dir: number) {
		this.pan(0, dir * Math.max(LANE, this.h - AXIS - this.plotTop - LANE));
	}

	pan(dx: number, dy: number) {
		this.x0 -= dx / this.ppy;
		this.scrollY += dy;
		this.clampView();
	}

	/** scrolls so a polity is in view (and its start, if it's off screen) */
	reveal(p: Polity) {
		const at = this.layout.laneOf.get(p.id);
		if (at && !at.group.pinned) {
			const y = laneY(at.group, at.lane);
			const plotH = this.h - AXIS - this.plotTop;
			if (y < this.scrollY || y + LANE > this.scrollY + plotH) this.scrollY = y - plotH / 3;
		}
		const [a, b] = this.range;
		if (endOf(p) < a || p.f > b) this.x0 = p.f - (b - a) * 0.1;
		this.clampView();
	}

	private clampView() {
		const span = this.w / this.ppy;
		this.x0 = clamp(this.x0, this.minYear - span * 0.5, this.maxYear - span * 0.5);
		this.scrollY = clamp(this.scrollY, 0, Math.max(0, this.layout.height - (this.h - AXIS - this.plotTop) + 40));
		this.bandScroll = clamp(this.bandScroll, 0, this.layout.band ? groupHeight(this.layout.band) - this.bandH : 0);
		this.redraw();
		this.hooks.onView();
	}

	/** the events to draw (the selected polity's, those among pinned ones), as markers on every participant's bar */
	setEvents(events: HistEvent[]) {
		this.evBy.clear();
		for (const e of events) for (const id of e.parts) (this.evBy.get(id) ?? this.evBy.set(id, []).get(id)!).push(e);
		// wars first, so their battles draw on top
		for (const list of this.evBy.values()) list.sort((a, b) => (a.kind === "war" ? 0 : 1) - (b.kind === "war" ? 0 : 1) || a.f - b.f);
		this.redraw();
	}

	setLayout(l: Layout) {
		this.layout = l;
		this.clampView();
	}

	redraw() {
		if (this.dirty) return;
		this.dirty = true;
		requestAnimationFrame(() => {
			this.dirty = false;
			this.draw();
		});
	}

	private resize() {
		const r = this.canvas.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		const keep = this.w ? this.range : null;
		this.w = r.width;
		this.h = r.height;
		this.canvas.width = Math.round(r.width * dpr);
		this.canvas.height = Math.round(r.height * dpr);
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		if (keep) this.show(...keep);
		else this.redraw();
	}

	// --- drawing ----------------------------------------------------------------

	private draw() {
		const { ctx, w, h, c } = this;
		ctx.fillStyle = c.bg;
		ctx.fillRect(0, 0, w, h);
		const [ya, yb] = this.range;

		ctx.save();
		ctx.beginPath();
		ctx.rect(0, AXIS, w, h - 2 * AXIS);
		ctx.clip();
		this.drawGrid();
		this.drawEraStripes();
		ctx.restore();

		const inView = (p: Polity) => {
			const [a, b] = p.reach ?? [p.f - p.ff / 2, endOf(p) + (p.tf ?? 0) / 2];
			return b >= ya && a <= yb;
		};
		const area = (groups: Group[], y0: number, y1: number) => {
			ctx.save();
			ctx.beginPath();
			ctx.rect(0, y0, w, y1 - y0);
			ctx.clip();
			// connectors first, so bars cover their ends
			for (const g of groups) for (const lane of g.lanes) for (const p of lane.polities) if (p.after) this.drawConnectors(p);
			const shown: [Polity, number][] = [];
			for (const g of groups) {
				const top = this.areaTop(g);
				const gy = g.y + top;
				if (gy > y1 || gy + groupHeight(g) < y0) continue;
				// group header: sticky name, rule above
				ctx.fillStyle = c.rule;
				ctx.fillRect(0, gy + 0.5, w, 1);
				ctx.font = this.font.small;
				ctx.fillStyle = g.pinned ? c.gold : `hsl(${g.region.hue ?? 0} 45% 62%)`;
				ctx.textBaseline = "middle";
				ctx.fillText(g.pinned ? Timeline.PINNED_LABEL : g.region.name, 8, Math.max(gy + HEADER / 2, y0 + HEADER / 2));
				g.lanes.forEach((lane, i) => {
					const ly = laneY(g, i) + top;
					if (ly > y1 || ly + LANE < y0) return;
					for (const p of lane.polities)
						if (inView(p)) {
							this.drawPolity(p, ly);
							if (this.evBy.has(p.id)) shown.push([p, ly]);
						}
				});
			}
			for (const [p, ly] of shown) this.drawEvents(p, ly);
			ctx.restore();
		};
		const band = this.layout.band;
		if (band) {
			ctx.fillStyle = Timeline.BAND_BG;
			ctx.fillRect(0, AXIS, w, this.bandH);
			area([band], AXIS, this.plotTop);
			ctx.fillStyle = c.gold;
			ctx.globalAlpha = 0.5;
			ctx.fillRect(0, this.plotTop - 1, w, 1);
			ctx.globalAlpha = 1;
		}
		area(this.layout.groups, this.plotTop, h - AXIS);

		ctx.save();
		ctx.beginPath();
		ctx.rect(0, AXIS, w, h - 2 * AXIS);
		ctx.clip();
		this.drawEventLinks();
		this.drawCursor();
		ctx.restore();

		this.axisRects = [];
		this.drawAxis(0, true);
		const pills = this.datePills();
		this.drawEras(TICKS, pills);
		this.drawDateLabels(TICKS, pills);
		this.drawEras(h - AXIS);
		this.drawAxis(h - TICKS, false);
	}

	/** linked to the selected polity, directly or through others */
	private lit(id: string) {
		return !!this.highlight && !!this.layout.clusterOf.get(this.highlight)?.has(id);
	}

	private drawPolity(p: Polity, ly: number) {
		const { ctx, c, w } = this;
		const hue = this.hooks.hue(p);
		const x0 = this.X(p.f - p.ff / 2);
		const end = endOf(p);
		const x1 = this.X(end + (p.tf ?? 0) / 2);
		const by = ly + BAR_Y;
		const hot = this.hover?.polity === p || this.highlight === p.id;
		const lit = this.lit(p.id); // in the selected polity's cluster
		// everything else is darker while a polity is selected (and shown)
		const dim = !lit && !hot && this.layout.clusterOf.has(this.highlight ?? "") ? 0.8 : 1;

		const text = hot || lit ? c.strong : `hsl(${hue} 40% ${72 * dim}%)`; // names, the polity's and its rulers'

		// bar, with faded ends where the dates are uncertain
		const fadeIn = this.X(p.f + p.ff / 2) - x0;
		const fadeOut = x1 - this.X(end - (p.tf ?? 0) / 2);
		const base = `hsl(${hue} 30% ${(lit ? 27 : hot ? 24 : 19) * dim}%)`;
		ctx.fillStyle = this.fill(x0, x1, base, fadeIn, fadeOut);
		ctx.fillRect(x0, by, x1 - x0, BAR_H);

		// rulers: alternating shades, overlapping terms in sub-rows
		if (p.rulers) {
			const rh = BAR_H / p.rows;
			const [ya, yb] = this.range;
			const [fa, fb] = p.free ?? [-Infinity, Infinity];
			let i = 0;
			for (const r of p.rulers) {
				i++;
				const rf = Math.max(r.f, fa);
				const re = Math.min(endOf(r), fb);
				if (re <= rf || re < ya || rf > yb || r.row >= p.rows) continue;
				const rx0 = this.X(rf);
				const rx1 = Math.max(this.X(re), rx0 + 1);
				const rhot = this.hover?.ruler === r;
				ctx.fillStyle = `hsl(${hue} 34% ${rhot ? 50 : ((i % 2 ? 29 : 35) + (lit ? 8 : 0)) * dim}%)`;
				const [ry, h] = r.alone ? [by, BAR_H] : [by + r.row * rh, rh];
				ctx.fillRect(rx0, ry + 0.5, rx1 - rx0 - (rx1 - rx0 > 3 ? 1 : 0), h - 1);
				if (h >= 11) this.label(r.name, rx0, rx1, ry + h / 2, this.font.ruler, text);
				if (this.matches.has(r)) {
					ctx.strokeStyle = c.gold;
					ctx.strokeRect(Math.round(rx0) + 0.5, ry + 0.5, Math.max(Math.round(rx1 - rx0) - 1, 1), h - 1);
				}
			}
		}
		if (hot || this.matches.has(p)) {
			ctx.strokeStyle = c.gold;
			ctx.lineWidth = 1;
			ctx.globalAlpha = hot ? 1 : 0.7;
			ctx.strokeRect(Math.round(x0) + 0.5, by + 0.5, Math.round(x1 - x0) - 1, BAR_H - 1);
			ctx.globalAlpha = 1;
		}
		// name: sticks to the left edge while the bar is wider than the screen
		const nx = Math.max(x0, 0) + 2;
		if (x1 - nx > 24) {
			ctx.save();
			ctx.beginPath();
			ctx.rect(nx, ly, Math.min(x1, w) - nx, NAME_H);
			ctx.clip();
			ctx.font = this.font.name;
			ctx.textBaseline = "middle";
			ctx.fillStyle = text;
			ctx.fillText(p.name, nx, ly + NAME_H / 2 + 1);
			ctx.restore();
		}
	}

	/**
	 * a polity's event markers in screen coordinates - shared by drawing and hit testing.
	 * wars: bars in up to 3 rows between the name and the bar (more overlapping ones share the top row),
	 * the rest: diamonds on the bar's top edge, nearby ones merged into a numbered badge
	 */
	private markers(p: Polity, ly: number): Marker[] {
		const y = ly + BAR_Y;
		const out: Marker[] = [];
		const dots: Marker[] = [];
		const rows: number[] = [];
		for (const e of this.evBy.get(p.id)!) {
			const x = this.X(e.f);
			if (e.kind === "war") {
				const x1 = Math.max(this.X(e.t ?? e.f), x + 3);
				let row = rows.findIndex((end) => end < x - 2);
				if (row < 0) row = rows.push(0) - 1;
				rows[row] = x1;
				if (x1 >= 0 && x <= this.w) out.push({ x, x1, y: y - (Math.min(row, 2) + 1) * WAR_PITCH, events: [e] });
			} else if (x >= -8 && x <= this.w + 8) dots.push({ x, y, events: [e] });
		}
		dots.sort((m, n) => m.x - n.x);
		let last: Marker | null = null;
		for (const d of dots) {
			if (last && d.x - last.x < 14) {
				last.events.push(...d.events);
				last.x = (last.x * (last.events.length - 1) + d.x) / last.events.length;
			} else out.push((last = d));
		}
		return out;
	}

	private drawEvents(p: Polity, ly: number) {
		const { ctx, c } = this;
		for (const m of this.markers(p, ly)) {
			const hot = m.events.some((e) => this.hover?.event === e || this.focusEvent === e) || (!!this.hover?.cluster && this.hover.cluster === m.events[0]);
			const color = hot ? c.gold : c.strong;
			if (m.x1 !== undefined) {
				// war: a bar over its years, with end caps
				ctx.fillStyle = color;
				ctx.globalAlpha = hot ? 1 : 0.6;
				ctx.fillRect(m.x, m.y, m.x1 - m.x, WAR_PITCH - 1);
				ctx.globalAlpha = 1;
				continue;
			}
			if (m.events.length > 1) {
				const label = String(m.events.length);
				ctx.font = this.font.badge;
				const r = Math.max(7.5, this.measure(label, this.font.badge) / 2 + 3.5);
				ctx.beginPath();
				ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
				ctx.fillStyle = color;
				ctx.fill();
				ctx.strokeStyle = c.deep;
				ctx.lineWidth = 1.5;
				ctx.stroke();
				ctx.fillStyle = c.deep;
				ctx.textAlign = "center";
				ctx.textBaseline = "middle";
				ctx.fillText(label, m.x, m.y + 0.5);
				ctx.textAlign = "left";
				continue;
			}
			const r = 6.5 + (hot ? 1.5 : 0);
			ctx.beginPath();
			ctx.moveTo(m.x, m.y - r);
			ctx.lineTo(m.x + r, m.y);
			ctx.lineTo(m.x, m.y + r);
			ctx.lineTo(m.x - r, m.y);
			ctx.closePath();
			ctx.fillStyle = color;
			ctx.fill();
			ctx.strokeStyle = c.deep;
			ctx.lineWidth = 1.5;
			ctx.stroke();
		}
	}

	/** the hovered (or focused) event: a line through all its participants' markers */
	private drawEventLinks() {
		const { ctx, c } = this;
		for (const e of new Set([this.focusEvent, this.hover?.event])) {
			if (!e) continue;
			const ys: number[] = [];
			for (const id of e.parts) {
				const at = this.layout.laneOf.get(id);
				if (!at) continue;
				const top = at.group.pinned ? AXIS : this.plotTop;
				const bottom = at.group.pinned ? this.plotTop : this.h - AXIS;
				ys.push(clamp(laneY(at.group, at.lane) + this.areaTop(at.group) + BAR_Y, top, bottom));
			}
			if (ys.length < 2) continue;
			const x = Math.round(this.X(e.f)) + 0.5;
			ctx.strokeStyle = c.gold;
			ctx.globalAlpha = 0.8;
			ctx.lineWidth = 1;
			ctx.setLineDash([3, 3]);
			ctx.beginPath();
			ctx.moveTo(x, Math.min(...ys));
			ctx.lineTo(x, Math.max(...ys));
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.globalAlpha = 1;
		}
	}

	/** bar fill: flat, or a gradient when an uncertain end is wide enough to see */
	private fill(x0: number, x1: number, color: string, fadeIn: number, fadeOut: number) {
		const wdt = x1 - x0;
		if (wdt <= 0 || (fadeIn < 2 && fadeOut < 2)) return color;
		const g = this.ctx.createLinearGradient(x0, 0, x1, 0);
		const clear = color.replace(")", " / 0)");
		g.addColorStop(0, fadeIn >= 2 ? clear : color);
		g.addColorStop(clamp(fadeIn / wdt, 0, 0.5), color);
		g.addColorStop(clamp(1 - fadeOut / wdt, 0.5, 1), color);
		g.addColorStop(1, fadeOut >= 2 ? clear : color);
		return g;
	}

	/** draws text centred-left in [x0, x1] if it fits */
	private label(text: string, x0: number, x1: number, y: number, font: string, color: string) {
		const vx0 = Math.max(x0, 0);
		const vx1 = Math.min(x1, this.w);
		const tw = this.measure(text, font);
		if (vx1 - vx0 < tw + 8) return;
		const { ctx } = this;
		ctx.font = font;
		ctx.fillStyle = color;
		ctx.textBaseline = "middle";
		ctx.fillText(text, vx0 + 4, y + 0.5);
	}

	private measure(text: string, font: string) {
		const key = font + text;
		let wdt = this.textWidths.get(key);
		if (wdt === undefined) {
			this.ctx.font = font;
			this.textWidths.set(key, (wdt = this.ctx.measureText(text).width));
		}
		return wdt;
	}

	private drawConnectors(p: Polity) {
		const to = this.layout.laneOf.get(p.id);
		if (!to) return;
		const { ctx } = this;
		for (const id of p.after!) {
			const from = this.layout.laneOf.get(id);
			if (!from || from.group.pinned !== to.group.pinned) continue;
			const lane = from.group.lanes[from.lane].polities;
			const pred = lane.find((q) => q.id === id)!;
			// in one lane: a straight line across the gap, unless a third polity sits in it (it would look like a part of the chain)
			const sameLane = from.group === to.group && from.lane === to.lane;
			if (sameLane && (p.f <= endOf(pred) || lane.some((q) => q !== p && q !== pred && q.f < p.f && endOf(q) > endOf(pred)))) continue;
			// split off while the predecessor lived on: straight down (or up) from its bar in that year, not from its end
			// centuries later. a successor older than its predecessor took it back (Latin Empire -> Byzantium 1261): at the predecessor's end
			const split = p.f < endOf(pred);
			const bx = split ? Math.round(this.X(p.f >= pred.f ? p.f : Math.min(endOf(pred), endOf(p)))) + 0.5 : this.X(p.f);
			const ax = split ? bx : this.X(endOf(pred));
			if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > this.w) continue;
			const ay = laneY(from.group, from.lane) + this.areaTop(from.group) + BAR_Y + BAR_H / 2;
			const by = laneY(to.group, to.lane) + this.areaTop(to.group) + BAR_Y + BAR_H / 2;
			// long connectors cross everything in between: only for the polity in focus and the selected one's cluster
			const focus = [this.highlight, this.hover?.polity.id];
			const hot = focus.includes(p.id) || focus.includes(id);
			const lit = this.lit(p.id) && this.lit(id);
			if (!hot && !lit && (from.group !== to.group || Math.abs(from.lane - to.lane) > 3)) continue;
			const dx = Math.max(Math.abs(bx - ax) / 2, 12);
			ctx.strokeStyle = hot || lit ? this.c.gold : this.c.dim;
			ctx.globalAlpha = hot ? 0.9 : lit ? 0.5 : 0.35;
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(ax, ay);
			if (split) ctx.lineTo(bx, by);
			else ctx.bezierCurveTo(ax + dx, ay, bx - dx, by, bx, by);
			ctx.stroke();
			ctx.globalAlpha = 1;
		}
	}

	/** tick step in years for the current zoom, and minor ticks per step */
	private ticks(): [number, number] {
		for (const [step, minor] of [[1, 1], [2, 2], [5, 5], [10, 5], [20, 4], [50, 5], [100, 5], [200, 4], [500, 5], [1000, 5]] as const)
			if (step * this.ppy >= 72) return [step, minor];
		return [2000, 4];
	}

	/** year values on tick marks: historical numbering, so "500 BC" sits at astronomical -499 */
	private *tickYears(step: number) {
		const [a, b] = this.range;
		const hist = (y: number) => (y <= 0 ? y - 1 : y);
		for (let v = Math.floor(hist(a) / step) * step; v <= hist(b) + step; v += step) yield { v, pos: v < 0 ? v + 1 : v === 0 ? 1 : v };
	}

	private drawGrid() {
		const { ctx } = this;
		const [step] = this.ticks();
		ctx.fillStyle = this.c.rule;
		ctx.globalAlpha = 0.45;
		for (const { pos } of this.tickYears(step)) ctx.fillRect(Math.round(this.X(pos)), AXIS, 1, this.h - 2 * AXIS);
		ctx.globalAlpha = 1;
	}

	/** behind the lanes: a faint stripe over each era, a faint line at each key date */
	private drawEraStripes() {
		const { ctx, c } = this;
		ctx.fillStyle = c.gold;
		for (const e of this.axis.eras) {
			const x0 = this.X(e.f);
			const x1 = this.X(endOf(e));
			if (x1 < 0 || x0 > this.w) continue;
			ctx.globalAlpha = this.axisHover === e ? 0.09 : 0.045;
			ctx.fillRect(x0, AXIS, x1 - x0, this.h - 2 * AXIS);
		}
		for (const d of this.axis.dates) {
			ctx.globalAlpha = this.axisHover === d ? 0.8 : 0.35;
			ctx.fillRect(Math.round(this.X(d.f)), AXIS, 1, this.h - 2 * AXIS);
		}
		ctx.globalAlpha = 1;
	}

	/** an era strip: each era as a bar with its name, overlapping ones (Eighty / Thirty Years' War) in two half rows */
	private drawEras(y: number, pills: Pill[] = []) {
		const { ctx, c, w } = this;
		ctx.fillStyle = c.deep;
		ctx.fillRect(0, y, w, ERAS);
		const eras = this.axis.eras;
		eras.forEach((e, i) => {
			const x0 = this.X(e.f);
			const x1 = Math.max(this.X(endOf(e)), x0 + 2);
			if (x1 < 0 || x0 > w) return;
			const clash = eras.findIndex((o, j) => j !== i && o.f < endOf(e) && e.f < endOf(o));
			const [ey, eh] = clash < 0 ? [y + 2, ERAS - 4] : [y + 2 + (clash < i ? (ERAS - 4) / 2 : 0), (ERAS - 4) / 2 - 1];
			const hot = this.axisHover === e;
			ctx.fillStyle = hot ? "hsl(40 50% 36%)" : "hsl(40 38% 22%)";
			ctx.fillRect(x0, ey, x1 - x0, eh);
			this.axisRects.push({ x0, x1, y0: ey, y1: ey + eh, item: e });
			// the name starts after any date label in its way
			let lx = Math.max(x0, 0);
			for (const p of pills) if (p.x <= lx + this.measure(e.name, this.font.era) + 8 && p.x + p.tw >= lx) lx = Math.max(lx, p.x + p.tw);
			if (eh >= 10) this.label(e.name, lx, x1, ey + eh / 2, this.font.era, hot ? c.strong : "hsl(40 60% 78%)");
		});
		for (const d of this.axis.dates) {
			const x = Math.round(this.X(d.f));
			if (x < -4 || x > w + 4) continue;
			ctx.fillStyle = c.gold;
			ctx.fillRect(x, y, 1, ERAS);
			this.axisRects.push({ x0: x - 4, x1: x + 4, y0: y, y1: y + ERAS, item: d });
		}
	}

	/** where the key-date labels go: right of their line, skipping those that would overlap the previous one */
	private datePills(): Pill[] {
		const out: Pill[] = [];
		let free = -Infinity;
		for (const d of [...this.axis.dates].sort((a, b) => a.f - b.f)) {
			const x = Math.round(this.X(d.f));
			const tw = this.measure(d.label, this.font.small) + 10;
			if (x + tw < 0 || x > this.w || x < free) continue;
			out.push({ d, x, tw });
			free = x + tw + 4;
		}
		return out;
	}

	/** key dates: a label in the top era strip, right of its line (the chart's top row holds the "pinned ×" and region names) */
	private drawDateLabels(y: number, pills: Pill[]) {
		const { ctx, c } = this;
		ctx.font = this.font.small;
		ctx.textBaseline = "middle";
		for (const { d, x, tw } of pills) {
			const hot = this.axisHover === d;
			ctx.fillStyle = hot ? c.gold : c.deep;
			ctx.fillRect(x, y + 1, tw, ERAS - 2);
			ctx.fillStyle = hot ? c.deep : c.gold;
			ctx.fillText(d.label, x + 5, y + ERAS / 2 + 0.5);
			this.axisRects.push({ x0: x, x1: x + tw, y0: y, y1: y + ERAS, item: d });
		}
	}

	/** an era or key date at (x, y) */
	axisHit(x: number, y: number) {
		for (let i = this.axisRects.length - 1; i >= 0; i--) {
			const r = this.axisRects[i];
			if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return r.item;
		}
		return null;
	}

	private drawAxis(y: number, isTop: boolean) {
		const { ctx, c, w } = this;
		const AXIS = TICKS; // the year-label strip only
		ctx.fillStyle = c.deep;
		ctx.fillRect(0, y, w, AXIS);
		ctx.fillStyle = c.rule;
		ctx.fillRect(0, isTop ? y + AXIS - 1 : y, w, 1);
		const [step, minor] = this.ticks();
		ctx.font = this.font.small;
		ctx.textBaseline = "middle";
		const edge = isTop ? y + AXIS - 1 : y + 1;
		const dir = isTop ? -1 : 1;
		for (const { v, pos } of this.tickYears(step)) {
			const x = Math.round(this.X(pos)) + 0.5;
			ctx.fillStyle = c.dim;
			ctx.fillRect(x - 0.5, Math.min(edge, edge + dir * 7), 1, 7);
			if (minor > 1 && (step / minor) * this.ppy >= 8)
				for (let k = 1; k < minor; k++) {
					const mx = Math.round(this.X(pos + (k * step) / minor));
					ctx.fillRect(mx, Math.min(edge, edge + dir * 3), 1, 3);
				}
			ctx.fillStyle = c.text;
			ctx.fillText(v === 0 ? "AD 1" : v < 0 ? `${-v} BC` : `${v}`, x + 4, y + AXIS / 2 + (isTop ? -2 : 2));
		}
		// the cursor's year, on both axes
		const cy = this.cursorYear();
		if (cy !== null) {
			const x = this.X(cy);
			const text = this.yearLabel(cy);
			const tw = this.measure(text, this.font.small) + 12;
			const lx = clamp(x - tw / 2, 0, w - tw);
			ctx.fillStyle = c.gold;
			ctx.fillRect(lx, y + 4, tw, AXIS - 8);
			ctx.fillStyle = c.deep;
			ctx.fillText(text, lx + 6, y + AXIS / 2 + 0.5);
		}
	}

	private cursorYear() {
		if (this.mouse) return this.year(this.mouse.x);
		return this.pinnedYear;
	}

	/** "1453" or "May 1453" once months are wide enough to matter */
	yearLabel(y: number) {
		const yr = Math.floor(y);
		if (this.ppy < 24) return formatYear(yr);
		const m = Math.floor((y - yr) * 12);
		return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m]} ${formatYear(yr)}`;
	}

	private drawCursor() {
		const { ctx, c } = this;
		const line = (year: number, alpha: number) => {
			const x = Math.round(this.X(year)) + 0.5;
			ctx.fillStyle = c.gold;
			ctx.globalAlpha = alpha;
			ctx.fillRect(x - 0.5, AXIS, 1, this.h - 2 * AXIS);
			ctx.globalAlpha = 1;
		};
		if (this.pinnedYear !== null) line(this.pinnedYear, 0.5);
		if (this.mouse) line(this.year(this.mouse.x), 0.9);
	}

	// --- hit testing ------------------------------------------------------------

	hitTest(x: number, y: number): Hit | null {
		if (y < AXIS || y > this.h - AXIS) return null;
		const inBand = y < this.plotTop;
		const groups = inBand ? [this.layout.band!] : this.layout.groups;
		const yr = this.year(x);
		for (const g of groups) {
			const cy = y - this.areaTop(g);
			const lane = Math.floor((cy - g.y - HEADER) / LANE);
			if (lane < 0 || lane >= g.lanes.length) continue;
			const within = cy - laneY(g, lane);
			const tol = 3 / this.ppy; // a few px of slack for thin bars
			const polities = g.lanes[lane].polities;
			// event markers first: diamonds/badges within a few px win, then the war bar under the pointer (the shortest)
			if (within >= NAME_H - 1 && within <= BAR_Y + 7) {
				const ly = laneY(g, lane) + this.areaTop(g);
				let best: Hit | null = null;
				let bestD = Infinity;
				for (const q of polities) {
					if (!this.evBy.has(q.id)) continue;
					for (const m of this.markers(q, ly)) {
						const d =
							m.x1 !== undefined
								? y >= m.y - 0.5 && y < m.y + WAR_PITCH + 0.5 && x >= m.x - 2 && x <= m.x1 + 2
									? 9 + (m.x1 - m.x) / 1e5
									: Infinity
								: Math.abs(x - m.x) <= 8 && Math.abs(y - m.y) <= 9
									? Math.abs(x - m.x)
									: Infinity;
						if (d < bestD) {
							bestD = d;
							best = m.events.length > 1 ? { polity: q, cluster: m.events[0], events: m.events } : { polity: q, event: m.events[0] };
						}
					}
				}
				if (best) return best;
			}
			// a ruler term first, topmost (drawn last) first: terms can stick out over a neighbour's bar
			if (within >= BAR_Y && within <= BAR_Y + BAR_H)
				for (let i = polities.length - 1; i >= 0; i--) {
					const q = polities[i];
					const row = Math.floor(((within - BAR_Y) / BAR_H) * q.rows);
					const [fa, fb] = q.free ?? [-Infinity, Infinity];
					const ruler = q.rulers?.find((r) => (r.alone || (r.row === row && r.row < q.rows)) && Math.max(r.f, fa) - tol <= yr && yr <= Math.min(endOf(r), fb) + tol && fa <= yr && yr <= fb);
					if (ruler) return { polity: q, ruler };
				}
			const p = polities.find((q) => q.f - q.ff / 2 - tol <= yr && yr <= endOf(q) + (q.tf ?? 0) / 2 + tol);
			return p ? { polity: p } : null;
		}
		return null;
	}

	/** is (x, y) on the band's "pinned ×" label (which clears the pins) */
	onPinnedLabel(x: number, y: number) {
		if (!this.layout.band || y < AXIS || y >= this.plotTop) return false;
		const cy = y - AXIS; // the label is sticky at the band's top, it doesn't scroll with the band
		return cy >= 4 && cy < HEADER - 4 && x >= 4 && x <= 12 + this.measure(Timeline.PINNED_LABEL, this.font.small);
	}

	// --- input ------------------------------------------------------------------

	private bindInput() {
		const cv = this.canvas;
		let drag: { x: number; y: number; moved: boolean } | null = null;

		cv.addEventListener(
			"wheel",
			(e) => {
				e.preventDefault(); // ctrl+wheel (and trackpad pinch) would zoom the page
				const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.h : 1;
				const dx = e.deltaX * unit;
				const dy = e.deltaY * unit;
				if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-dy * 0.0025), e.offsetX);
				else if (e.shiftKey) this.pan(-(dy || dx), 0);
				else if (e.offsetY < this.plotTop && this.layout.band && groupHeight(this.layout.band) > this.bandH) {
					this.bandScroll += dy;
					this.pan(-dx, 0);
				} else this.pan(-dx, dy);
			},
			{ passive: false },
		);
		cv.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			drag = { x: e.clientX, y: e.clientY, moved: false };
			cv.setPointerCapture(e.pointerId);
		});
		cv.addEventListener("pointermove", (e) => {
			this.mouse = { x: e.offsetX, y: e.offsetY };
			if (drag) {
				const dx = e.clientX - drag.x;
				const dy = e.clientY - drag.y;
				if (drag.moved || Math.abs(dx) + Math.abs(dy) > 3) {
					drag.moved = true;
					cv.classList.add("dragging");
					this.pan(dx, -dy);
					drag.x = e.clientX;
					drag.y = e.clientY;
				}
			}
			const item = drag?.moved ? null : this.axisHit(e.offsetX, e.offsetY);
			this.axisHover = item;
			this.setHover(drag?.moved || item ? null : this.hitTest(e.offsetX, e.offsetY), e);
			if (item) this.showAxisTip(item, e);
			if (!drag?.moved && this.onPinnedLabel(e.offsetX, e.offsetY)) this.canvas.classList.add("over");
			this.redraw();
		});
		cv.addEventListener("pointerup", (e) => {
			const click = drag && !drag.moved;
			drag = null;
			cv.classList.remove("dragging");
			if (!click) return;
			const item = this.axisHit(e.offsetX, e.offsetY);
			if (item) this.hooks.onAxis(item, e);
			else this.hooks.onClick(this.hitTest(e.offsetX, e.offsetY), this.year(e.offsetX), e);
		});
		cv.addEventListener("auxclick", (e) => {
			if (e.button !== 1) return;
			const item = this.axisHit(e.offsetX, e.offsetY);
			if (item) this.hooks.onAxis(item, e);
			else this.hooks.onClick(this.hitTest(e.offsetX, e.offsetY), this.year(e.offsetX), e);
		});
		cv.addEventListener("pointerleave", () => {
			this.mouse = null;
			this.axisHover = null;
			this.setHover(null);
			this.redraw();
		});
		window.addEventListener("keydown", (e) => {
			if (e.target instanceof HTMLInputElement) return;
			if (e.key === "+" || e.key === "=") this.zoom(1.5, this.mouse?.x);
			else if (e.key === "-" || e.key === "_") this.zoom(1 / 1.5, this.mouse?.x);
			else if (e.key === "ArrowLeft") this.pan(this.w / 8, 0);
			else if (e.key === "ArrowRight") this.pan(-this.w / 8, 0);
			else if (e.key === "ArrowUp") this.pan(0, -LANE * 3);
			else if (e.key === "ArrowDown") this.pan(0, LANE * 3);
			else if (e.key === "PageUp") this.page(-1);
			else if (e.key === "PageDown") this.page(1);
			else return;
			e.preventDefault();
		});
	}

	private showAxisTip(item: AxisItem, e: PointerEvent) {
		this.canvas.classList.add("over");
		this.tip.hidden = false;
		this.tip.innerHTML = "";
		const strong = document.createElement("strong");
		strong.textContent = item.name;
		const span = document.createElement("span");
		span.textContent = "label" in item ? `${formatDate(item.from)} · click: who was there` : dateRange(item);
		this.tip.append(strong, span);
		const r = this.canvas.getBoundingClientRect();
		this.tip.style.transform = `translate(${r.left + Math.min(e.offsetX + 14, r.width - this.tip.offsetWidth - 8)}px, ${r.top + e.offsetY + 18}px)`;
	}

	private setHover(hit: Hit | null, e?: PointerEvent) {
		this.hover = hit;
		this.canvas.classList.toggle("over", !!hit);
		if (!hit || !e) {
			this.tip.hidden = true;
			return;
		}
		if (hit.events) {
			this.tip.hidden = false;
			this.tip.innerHTML = "";
			const strong = document.createElement("strong");
			strong.textContent = `${hit.events.length} events - click to zoom in`;
			const span = document.createElement("span");
			span.textContent = hit.events.slice(0, 6).map((e) => `${eventDates(e)} ${e.name}`).join(" · ") + (hit.events.length > 6 ? " …" : "");
			this.tip.append(strong, span);
			const r = this.canvas.getBoundingClientRect();
			this.tip.style.transform = `translate(${r.left + Math.min(e.offsetX + 14, r.width - this.tip.offsetWidth - 8)}px, ${r.top + e.offsetY + 18}px)`;
			return;
		}
		const s = hit.event ?? hit.ruler ?? hit.polity;
		this.tip.hidden = false;
		this.tip.innerHTML = "";
		const strong = document.createElement("strong");
		strong.textContent = s.name;
		const span = document.createElement("span");
		span.textContent = hit.event
			? `${hit.event.kind} · ${eventDates(hit.event)} · ${hit.event.parts.map(this.partName).join(", ")}`
			: hit.ruler
				? `${hit.polity.name} · ${dateRange(hit.ruler)}`
				: dateRange(hit.polity);
		this.tip.append(strong, span);
		const r = this.canvas.getBoundingClientRect();
		const tx = Math.min(e.offsetX + 14, r.width - this.tip.offsetWidth - 8);
		this.tip.style.transform = `translate(${r.left + tx}px, ${r.top + e.offsetY + 18}px)`;
	}
}

export const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b);

export const dateRange = (s: { from: string; to: string | null }) => (s.from === s.to ? formatDate(s.from) : `${formatDate(s.from)} – ${formatDate(s.to)}`);

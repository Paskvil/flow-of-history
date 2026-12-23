// build the app's data: data/wd/*.json + data/wp/*.json + data/overrides/*.json -> public/data/ (manifest + hashed chunks)
// usage: node pipeline/build.mjs [--min-importance N]
// the steps are in pipeline/build/, in this order: load -> curate -> polities (+ rulers) -> events
import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { readJson, report, root, span } from "./build/common.mjs";
import { curate } from "./build/curate.mjs";
import { buildEvents } from "./build/events.mjs";
import { loadSources } from "./build/load.mjs";
import { buildPolities } from "./build/polities.mjs";

const arg = (name, dflt) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : dflt;
};
const MIN_IMPORTANCE = Number(arg("min-importance", 10)); // the app filters further ("detail": 50 / 30 / 10)

const regions = (await readJson("data/regions.json")).regions;
const { sources, overrides, wpSources, redirects, wpLost } = await loadSources(regions, MIN_IMPORTANCE);
const { folded, byWd } = curate({ sources, overrides, wpSources });
const { polities, rulerChunks } = buildPolities({ sources, overrides, byWd, redirects });
const events = await buildEvents({ polities, folded, redirects });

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
await mkdir(new URL(".cache/", root), { recursive: true });
await writeFile(new URL(".cache/build-report.json", root), JSON.stringify(report, null, 1));

const nRulers = [...rulerChunks.values()].reduce((n, c) => n + Object.values(c).reduce((m, r) => m + r.length, 0), 0);
console.log(`importance >= ${MIN_IMPORTANCE}: ${polities.length} polities, ${polities.filter((p) => p.rc).length} with rulers, ${nRulers} ruler terms, ${events.length} events`);
console.log(`  event participants outside their bar: ${report.eventsMoved?.filter((l) => !l.endsWith("dropped")).length ?? 0} moved to a predecessor/successor, ${report.eventsMoved?.filter((l) => l.endsWith("dropped")).length ?? 0} dropped (eventsMoved in the report)`);
console.log(`  dropped polities: ${report.dropped.length}, ruler terms dropped: ${report.rulersDropped}, ends inferred: ${report.rulersEndInferred}, merged: ${report.rulersMerged} (see .cache/build-report.json)`);
for (const w of wpLost) console.warn(`  warning: ${w}`);
for (const [f, n] of Object.entries(sizes)) console.log(`  ${f}  ${(n / 1024).toFixed(0)} KB`);
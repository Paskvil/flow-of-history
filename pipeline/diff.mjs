// what changed on the timeline since a commit: builds both and compares
// usage: node pipeline/diff.mjs [commit, default HEAD] [--all]   (--all: no cut-off lists)
import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { range, readBuilt } from "./built.mjs";

const root = new URL("../", import.meta.url);
const args = process.argv.slice(2);
const ref = args.find((a) => !a.startsWith("--")) ?? "HEAD";
const MAX = args.includes("--all") ? Infinity : 25;
const run = (cmd, a, opts) => execFileSync(cmd, a, { cwd: fileURLToPath(root), stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 30, ...opts });

// the old side is built with the old code, so a change in the build shows up as well
const base = new URL(".cache/diff-base/", root);
await rm(base, { recursive: true, force: true });
await mkdir(new URL(".cache/", base), { recursive: true });
const commit = String(run("git", ["rev-parse", "--short", `${ref}^{commit}`])).trim();
run("tar", ["-x", "-C", fileURLToPath(base)], { input: run("git", ["archive", commit, "data", "pipeline"]), stdio: ["pipe", "ignore", "inherit"] });
run("node", [fileURLToPath(new URL("pipeline/build.mjs", base))], { stdio: ["ignore", "ignore", "ignore"] });
run("node", ["pipeline/build.mjs"]);
const [a, b] = await Promise.all([readBuilt(base), readBuilt(root)]);
await rm(base, { recursive: true, force: true });

const print = (title, lines) => {
	if (!lines.length) return;
	console.log(`\n${title} (${lines.length})`);
	for (const l of lines.slice(0, MAX)) console.log(`  ${l}`);
	if (lines.length > MAX) console.log(`  ... ${lines.length - MAX} more (--all)`);
};
const brief = (p) => `${p.id}  ${range(p)}  ${p.regions.join(",")}  ${p.rulers.length} rulers`;
const terms = (o) => [...o.polities.values()].reduce((n, p) => n + p.rulers.length, 0);
const withRulers = (o) => [...o.polities.values()].filter((p) => p.rulers.length).length;
const count = (name, f) => `${name} ${f(a)}${f(a) === f(b) ? "" : ` -> ${f(b)}`}`;
console.log(`${commit} -> now: ${count("polities", (o) => o.polities.size)}, ${count("with rulers", withRulers)}, ${count("terms", terms)}, ${count("events", (o) => o.events.length)}`);

const both = [...b.polities.values()].filter((p) => a.polities.has(p.id)).map((p) => [a.polities.get(p.id), p]);
print("new", [...b.polities.values()].filter((p) => !a.polities.has(p.id)).map(brief));
print("gone", [...a.polities.values()].filter((p) => !b.polities.has(p.id)).map(brief));
const changed = (title, f) => print(title, both.filter(([x, y]) => f(x) !== f(y)).map(([x, y]) => `${y.id}  ${f(x) || "-"}  ->  ${f(y) || "-"}`));
changed("dates", (p) => range(p) + (p.nominalTo ? ` (in name ${p.nominalTo})` : ""));
changed("names", (p) => p.name);
changed("regions", (p) => p.regions.join(","));
changed("predecessors", (p) => (p.after ?? []).join(","));
changed("ended", (p) => (p.ended ? [p.ended.how, p.ended.by && `by ${p.ended.by}`, p.ended.note && `(${p.ended.note})`].filter(Boolean).join(" ") : ""));
changed("periods", (p) => (p.periods ?? []).map((x) => x.name).join(", "));

const term = (r) => `${r.name} ${range(r)}`;
const rulers = [];
for (const [x, y] of both) {
	const [old, now] = [x, y].map((p) => new Set(p.rulers.map(term)));
	const [plus, minus] = [[...now].filter((t) => !old.has(t)), [...old].filter((t) => !now.has(t))];
	const some = (sign, l) => l.slice(0, 3).map((t) => ` ${sign} ${t}`).join(";") + (l.length > 3 ? `; ${sign} ${l.length - 3} more` : "");
	if (plus.length + minus.length) rulers.push(`${y.id}  ${x.rulers.length} -> ${y.rulers.length}:${some("-", minus)}${minus.length && plus.length ? ";" : ""}${some("+", plus)}`);
}
print("rulers", rulers);

const [ea, eb] = [a, b].map((o) => new Map(o.events.map((e) => [e.id, e])));
const ev = (e) => `${e.name} (${Math.floor(e.f)})`;
print("events new", [...eb.values()].filter((e) => !ea.has(e.id)).sort((x, y) => y.imp - x.imp).map(ev));
print("events gone", [...ea.values()].filter((e) => !eb.has(e.id)).map(ev));
print("events with other participants", [...eb.values()].filter((e) => ea.has(e.id) && [...ea.get(e.id).parts].sort().join() !== [...e.parts].sort().join()).map((e) => `${ev(e)}: ${ea.get(e.id).parts.join(",")} -> ${e.parts.join(",")}`));

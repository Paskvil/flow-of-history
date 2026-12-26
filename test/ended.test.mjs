import assert from "node:assert/strict";
import { test } from "node:test";
import { unlink } from "../pipeline/build/curate.mjs";
import { endings } from "../pipeline/build/ended.mjs";
import { buildPolities } from "../pipeline/build/polities.mjs";

const polity = (id, wd, from, to, more) => ({ id, wd, name: id, from, to, importance: 50, regions: ["asia.china"], ...more });
const run = (sources, overrides = {}) => ({ sources, byWd: new Map(sources.map((s) => [s.wd, s])), overrides: new Map(Object.entries(overrides)), redirects: new Map() });
const after = (built, id) => built.polities.find((p) => p.id === id).after ?? [];

test("ended: the link to the conqueror goes, from both sides, others stay", () => {
	const jin = polity("later-jin", "Q1", "936", "947", { ended: { how: "conquered", by: "Q2" }, rel: [{ type: "replacedBy", wd: "Q2" }, { type: "replacedBy", wd: "Q3" }] });
	const liao = polity("liao", "Q2", "916", "1125", { rel: [{ type: "replaces", wd: "Q1" }] });
	const han = polity("later-han", "Q3", "947", "951");
	const built = buildPolities(run([jin, liao, han]));
	assert.deepEqual(after(built, "liao"), []);
	assert.deepEqual(after(built, "later-han"), ["later-jin"]);
	assert.deepEqual(built.polities.find((p) => p.id === "later-jin").ended, { how: "conquered", by: "liao" });
});

test("ended: only that direction is dropped, a rebel state keeps its predecessor", () => {
	const liao = polity("liao", "Q1", "916", "1125", { ended: { how: "conquered", by: "Q2" } });
	const jin = polity("jin", "Q2", "1115", "1234", { rel: [{ type: "replacedBy", wd: "Q1" }] });
	assert.deepEqual(after(buildPolities(run([liao, jin])), "liao"), ["jin"]);
});

test("ended: warns about an override that links the pair, not about a fetched link", () => {
	const a = polity("a", "Q1", "900", "950", { ended: { how: "annexed", by: "Q2" }, rel: [{ type: "replacedBy", wd: "Q2" }] });
	const b = polity("b", "Q2", "900", "1000");
	assert.equal(endings(run([a, b])).warnings.length, 0);
	assert.match(endings(run([a, b], { a: { rel: a.rel } })).warnings[0], /^a -> b: linked by an override/);
	assert.match(endings(run([a, b], { b: { rel: [{ type: "follows", wd: "Q1" }] } })).warnings[0], /^a -> b: linked/);
});

test("ended: an unknown kind stops the build, an unknown conqueror warns", () => {
	assert.throws(() => endings(run([polity("a", "Q1", "900", "950", { ended: { how: "crushed" } })])), /use conquered, annexed, overthrown, dissolved/);
	const { ended, warnings } = endings(run([polity("a", "Q1", "900", "950", { ended: { how: "conquered", by: "Q9" } })]));
	assert.match(warnings[0], /Q9, which isn't built/);
	assert.deepEqual(ended.get("a"), { how: "conquered" });
});

test("unlink: the successor goes from both sides, the opposite direction stays", () => {
	const republic = polity("republic", "Q1", "1918", "1919", { rel: [{ type: "replacedBy", wd: "Q2" }, { type: "replaces", wd: "Q2" }] });
	const soviet = polity("soviet", "Q2", "1919", "1919", { unlink: ["Q1"], rel: [{ type: "replacedBy", wd: "Q1" }, { type: "follows", wd: "Q1" }] });
	unlink([republic, soviet]);
	const built = buildPolities(run([republic, soviet]));
	assert.deepEqual(after(built, "republic"), []);
	assert.deepEqual(after(built, "soviet"), ["republic"]);
});

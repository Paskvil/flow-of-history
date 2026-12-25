import assert from "node:assert/strict";
import { test } from "node:test";
import { circaDecades, linkProblems, markShared, sectionsOf } from "../pipeline/checks.mjs";
import { buildIndex, search } from "../src/search.ts";

test("linkProblems: the reign has to fall into the person's life", () => {
	const ok = { human: true };
	assert.equal(linkProblems({ from: "894", to: "905" }, { ...ok, died: "565" }).length, 1); // Diarmait of Osraige isn't the High King
	assert.equal(linkProblems({ from: "1100", to: "1110" }, { ...ok, born: "1200", died: "1250" }).length, 1);
	assert.equal(linkProblems({ from: "-26", to: "14" }, { ...ok, born: "-62", died: "14-08-19" }).length, 0);
	assert.equal(linkProblems({ from: "574?", to: "574?" }, { ...ok, died: "573" }).length, 0); // within the circa
	assert.equal(linkProblems({ from: "-962", to: "-934" }, { human: false, about: "set of mythological Greek characters" }).length, 1); // Capys
	assert.equal(linkProblems({ from: "-1233", to: "-1204" }, { human: false, about: "legendary king of Athens" }).length, 0);
	assert.equal(linkProblems({ from: "-1331?", to: "-1307?" }, { ...ok, died: "-1400~c" }).length, 0); // the 14th century BC
});

test("markShared: only new entries, a reviewed one stays as it is", () => {
	const sources = { old: { page: "List", status: "ok" }, a: { page: "List", status: "ok" }, b: { page: "Other", status: "ok" } };
	markShared(sources, new Set(["a", "b"]));
	assert.deepEqual(sources.old, { page: "List", status: "ok" });
	assert.equal(sources.a.status, "suggested");
	assert.match(sources.a.note, /shared with old/);
	assert.equal(sources.b.status, "ok");
});

test("search: one row per person, not per name; accents don't matter", () => {
	const r = (wd, name, wiki) => ({ wd, name, wiki });
	const index = buildIndex([
		{ name: "Ragusa", imp: 50, rulers: [r("Q1", "Antonio de Bona"), r("Q2", "Antonio de Bona")] },
		{ name: "Austria", imp: 90, rulers: [r("Q3", "Franz Joseph I", "Franz_Joseph_I")] },
		{ name: "Głogów", imp: 80, rulers: [r("Q3", "Franz Joseph I", "Franz_Joseph_I_of_Austria"), r("wp:x/Franz", "Franz Joseph I", "Franz_Joseph_I")] },
	]);
	assert.equal(search(index, "antonio").top.length, 2);
	assert.deepEqual(search(index, "franz").top.map((e) => e.also), [2]);
	assert.equal(search(index, "glogow").top[0].name, "Głogów");
});

test("search: polities only (their periods count as well), rulers only", () => {
	const index = buildIndex([{ name: "Han", imp: 90, periods: [{ name: "Western Han" }], rulers: [{ wd: "Q1", name: "Emperor Wu of Han" }] }]);
	const names = (polities, rulers) => search(index, "han", { polities, rulers }).all.map((e) => e.name);
	assert.deepEqual(names(true, false), ["Han", "Western Han"]);
	assert.deepEqual(names(false, true), ["Emperor Wu of Han"]);
	assert.equal(names(true, true).length, 3);
});

test("section is sections with one title", () => {
	assert.deepEqual(sectionsOf({ section: "Monarchs" }), ["Monarchs"]);
	assert.deepEqual(sectionsOf({ sections: ["A", "B"] }), ["A", "B"]);
	assert.deepEqual(sectionsOf({ sections: "Monarchs" }), ["Monarchs"]);
	assert.equal(sectionsOf({}), undefined);
	const sources = { a: { page: "P", section: "A" }, b: { page: "P", section: "B" } };
	markShared(sources, new Set(["a", "b"]));
	assert.equal(sources.a.status, undefined);
});

test("ends: decade - only single circa dates, never into another ruler", () => {
	const r = (from, to = from) => ({ from, to });
	const out = circaDecades([r("458?"), r("484?"), r("490?"), r("567?", "568"), r("570?"), r("600")]).map((x) => `${x.from}..${x.to}`);
	assert.deepEqual(out, ["453?..463?", "479?..487?", "487?..495?", "567?..568", "568?..575?", "600..600"]);
});

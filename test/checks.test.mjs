import assert from "node:assert/strict";
import { test } from "node:test";
import { linkProblems, markShared } from "../pipeline/checks.mjs";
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

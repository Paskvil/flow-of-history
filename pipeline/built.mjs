// reads a finished build (public/data/) back in, for show.mjs and diff.mjs
import { readFile } from "node:fs/promises";

/** -> { polities: Map(id -> polity with its `rulers`), events } */
export async function readBuilt(root) {
	const json = async (f) => JSON.parse(await readFile(new URL(`public/data/${f}`, root), "utf8"));
	const manifest = await json("manifest.json");
	const polities = new Map((await json(manifest.polities)).map((p) => [p.id, { ...p, rulers: [] }]));
	for (const f of Object.values(manifest.rulers)) for (const [id, rulers] of Object.entries(await json(f))) polities.get(id).rulers = rulers;
	return { polities, events: await json(manifest.events) };
}

export const range = (s) => `${s.from ?? "?"} .. ${s.to ?? ""}`.trimEnd();

// a polity's lineage: the chain of predecessors and successors it belongs to (Francia -> West Francia -> Kingdom of France -> ...)

import { endOf, type Polity } from "./data";

const OVERLAP = 50; // years a predecessor may outlive its successor's start and still count
const NEAR = 10; // gaps below this count as equal, so importance decides (UK over the Irish Free State after 1922)
const dist = (gap: number) => Math.max(Math.abs(gap), NEAR);

/**
 * follows the succession links both ways, one polity per step: the closest in time (within NEAR years), then the most important.
 * a chain, not the whole connected graph - Francia's other successors (East Francia -> Holy Roman Empire) stay out
 */
export function lineage(p: Polity, all: Polity[], byId: Map<string, Polity>): Polity[] {
	const successors = new Map<string, Polity[]>();
	for (const q of all) for (const a of q.after ?? []) (successors.get(a) ?? successors.set(a, []).get(a)!).push(q);
	const chain = [p];
	const best = (cands: Polity[], gap: (q: Polity) => number) =>
		cands.filter((q) => !chain.includes(q) && gap(q) >= -OVERLAP).sort((a, b) => dist(gap(a)) - dist(gap(b)) || b.imp - a.imp)[0];

	for (let cur = p, prev; (prev = best((cur.after ?? []).map((id) => byId.get(id)!).filter(Boolean), (q) => cur.f - endOf(q))); cur = prev) chain.unshift(prev);
	for (let cur = p, next; (next = best(successors.get(cur.id) ?? [], (q) => q.f - endOf(cur))); cur = next) chain.push(next);
	return chain;
}

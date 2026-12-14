// a polity's lineage: all its ancestors (predecessors of predecessors ...) and all its descendants

import type { Polity } from "./data";

/**
 * ancestors are followed only backwards and descendants only forwards - never sideways into siblings, or
 * Kingdom of France -> Francia -> East Francia -> Holy Roman Empire -> ... would pull in a web of 83 polities
 */
export function lineage(p: Polity, all: Polity[], byId: Map<string, Polity>): Polity[] {
	const successors = new Map<string, Polity[]>();
	for (const q of all) for (const a of q.after ?? []) (successors.get(a) ?? successors.set(a, []).get(a)!).push(q);
	const tree = new Set([p]);
	const walk = (from: Polity, next: (q: Polity) => Polity[]) => {
		const stack = [from];
		while (stack.length)
			for (const n of next(stack.pop()!))
				if (!tree.has(n)) {
					tree.add(n);
					stack.push(n);
				}
	};
	walk(p, (q) => (q.after ?? []).map((id) => byId.get(id)!).filter(Boolean));
	walk(p, (q) => successors.get(q.id) ?? []);
	return [...tree];
}

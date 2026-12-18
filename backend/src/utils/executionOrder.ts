interface OrderNode {
  id: string;
  label?: string;
}
interface OrderEdge {
  source: string;
  target: string;
}

// Explicit orders must be complete and topological. Report the first violated wire.
export function validateExecutionOrder(nodes: readonly OrderNode[], edges: readonly OrderEdge[], order: readonly string[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const positions = new Map(order.map((id, index) => [id, index]));
  if (byId.size !== nodes.length || positions.size !== nodes.length || order.length !== nodes.length ||
    nodes.some((node) => !positions.has(node.id))) {
    throw new Error("Execution order must contain every node exactly once.");
  }
  for (const { source, target } of edges) {
    const from = positions.get(source);
    const to = positions.get(target);
    if (from === undefined || to === undefined) throw new Error("A connection references a missing node.");
    if (from >= to) {
      throw new Error(`${byId.get(source)?.label || source} must run before ${byId.get(target)?.label || target}.`);
    }
  }
}

// Preserve the original FIFO algorithm when there is no explicit preference.
export function resolveExecutionOrder<T extends OrderNode>(nodes: readonly T[], edges: readonly OrderEdge[], preferred?: readonly string[]): T[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) throw new Error("Workflow contains duplicate node IDs.");
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const { source, target } of edges) {
    if (!byId.has(source) || !byId.has(target)) throw new Error("A connection references a missing node.");
    indegree.set(target, indegree.get(target)! + 1);
    const targets = outgoing.get(source) || [];
    targets.push(target);
    outgoing.set(source, targets);
  }
  const ranks = new Map(preferred?.map((id, index) => [id, index]));
  const rank = (node: T) => ranks.get(node.id) ?? Infinity;
  const queue = nodes.filter((node) => indegree.get(node.id) === 0);
  const ordered: T[] = [];
  while (queue.length) {
    if (ranks.size) {
      queue.sort((a, b) => rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1);
    }
    const node = queue.shift()!;
    ordered.push(node);
    for (const target of outgoing.get(node.id) || []) {
      const remaining = indegree.get(target)! - 1;
      indegree.set(target, remaining);
      if (remaining === 0) queue.push(byId.get(target)!);
    }
  }
  if (ordered.length !== nodes.length) throw new Error("Workflow contains a cycle. Remove a connection to continue.");
  return ordered;
}

/** One line of an order, as far as comparing two versions of it needs. */
export type RevisionLine = {
  product_id: string;
  product_name: string;
  quantity: number;
};

export type RevisionChange =
  | { kind: "added"; productId: string; name: string; quantity: number }
  | { kind: "removed"; productId: string; name: string; quantity: number }
  | { kind: "changed"; productId: string; name: string; from: number; to: number };

/** Adds up lines of the same product (an order can hold one product twice, split by purchase category). */
function totals(lines: RevisionLine[]) {
  const map = new Map<string, { name: string; quantity: number }>();
  for (const line of lines) {
    const current = map.get(line.product_id);
    map.set(line.product_id, {
      name: current?.name || line.product_name,
      quantity: (current?.quantity ?? 0) + Number(line.quantity),
    });
  }
  return map;
}

/**
 * What the buyer changed between the order they called back (or that was cancelled) and the order they sent
 * again: products added, removed, and quantities changed. Unchanged lines are left out. Sorted by name.
 */
export function diffOrderLines(
  previous: RevisionLine[],
  current: RevisionLine[],
): RevisionChange[] {
  const before = totals(previous);
  const after = totals(current);
  const changes: RevisionChange[] = [];
  for (const [productId, now] of after) {
    const was = before.get(productId);
    if (!was) changes.push({ kind: "added", productId, name: now.name, quantity: now.quantity });
    else if (was.quantity !== now.quantity)
      changes.push({
        kind: "changed",
        productId,
        name: now.name,
        from: was.quantity,
        to: now.quantity,
      });
  }
  for (const [productId, was] of before) {
    if (!after.has(productId))
      changes.push({ kind: "removed", productId, name: was.name, quantity: was.quantity });
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name));
}

/** One short sentence per change, for the wholesaler's order card. */
export function describeRevisionChange(change: RevisionChange): string {
  switch (change.kind) {
    case "added":
      return `Added: ${change.name} × ${change.quantity}`;
    case "removed":
      return `Removed: ${change.name} (was ${change.quantity})`;
    case "changed":
      return `${change.name}: ${change.from} → ${change.to}`;
  }
}

/**
 * Which wholesaler each "order being changed" belongs to, kept per pharmacy in this browser so a draft opened in
 * the cart is still linked when the order is placed after a reload. Maps wholesaler id → { order id, number }.
 */
export type CartRevisions = Record<string, { orderId: string; orderNumber: string }>;

export function revisionStorageKey(pharmacyId: string) {
  return `order-revisions:${pharmacyId}`;
}

export function readCartRevisions(raw: string | null): CartRevisions {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: CartRevisions = {};
    for (const [wholesalerId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as { orderId?: unknown; orderNumber?: unknown } | null;
      if (entry && typeof entry.orderId === "string" && typeof entry.orderNumber === "string") {
        result[wholesalerId] = { orderId: entry.orderId, orderNumber: entry.orderNumber };
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** The order ids to send with a checkout: only for wholesalers that still have lines in the cart. */
export function revisedOrderIdsFor(
  revisions: CartRevisions,
  wholesalerIdsInCart: string[],
): string[] {
  const inCart = new Set(wholesalerIdsInCart);
  return Object.entries(revisions)
    .filter(([wholesalerId]) => inCart.has(wholesalerId))
    .map(([, revision]) => revision.orderId);
}

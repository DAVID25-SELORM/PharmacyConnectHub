import { supabase } from "@/integrations/supabase/client";
import {
  describeRevisionChange,
  diffOrderLines,
  type RevisionChange,
  type RevisionLine,
} from "@/lib/order-revision";

export type OrderRevisionInfo = {
  /** The buyer called this order back to change it (it stays cancelled). */
  recalled: boolean;
  /** This order replaces an earlier one the buyer called back or that was cancelled. */
  replaces: { orderNumber: string; changes: RevisionChange[] } | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabase as any;

/**
 * Recall and revision details for the wholesaler's orders. Read separately from the main order list and
 * ignored on any error, so the list still loads before the database change is applied.
 */
export async function loadOrderRevisions(
  orders: Array<{ id: string; order_items: RevisionLine[] }>,
): Promise<Record<string, OrderRevisionInfo>> {
  if (orders.length === 0) return {};
  const ids = orders.map((order) => order.id);
  const result: Record<string, OrderRevisionInfo> = {};
  try {
    const rows: Array<{
      id: string;
      recalled_at: string | null;
      replaces_order_id: string | null;
    }> = [];
    for (let start = 0; start < ids.length; start += 200) {
      const { data, error } = await db()
        .from("orders")
        .select("id,recalled_at,replaces_order_id")
        .in("id", ids.slice(start, start + 200))
        .or("recalled_at.not.is.null,replaces_order_id.not.is.null");
      if (error) return {};
      rows.push(...(data ?? []));
    }
    const previousIds = [
      ...new Set(
        rows.map((row) => row.replaces_order_id).filter((id): id is string => Boolean(id)),
      ),
    ];
    const previous: Record<string, { order_number: string; order_items: RevisionLine[] }> = {};
    if (previousIds.length > 0) {
      const { data, error } = await db()
        .from("orders")
        .select("id,order_number,order_items(product_id,product_name,quantity)")
        .in("id", previousIds);
      if (!error) {
        for (const row of data ?? []) previous[row.id] = row;
      }
    }
    const linesById = Object.fromEntries(orders.map((order) => [order.id, order.order_items]));
    for (const row of rows) {
      const before = row.replaces_order_id ? previous[row.replaces_order_id] : undefined;
      result[row.id] = {
        recalled: Boolean(row.recalled_at),
        replaces: before
          ? {
              orderNumber: before.order_number,
              changes: diffOrderLines(before.order_items ?? [], linesById[row.id] ?? []),
            }
          : null,
      };
    }
    return result;
  } catch {
    return {};
  }
}

/** Shown on the wholesaler's order card. */
export function OrderRevisionNote({ info }: { info: OrderRevisionInfo | undefined }) {
  if (!info) return null;
  if (info.recalled) {
    return (
      <div className="mt-2 rounded-md border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        The buyer called this order back to make changes. Do not prepare it. A revised order may
        follow.
      </div>
    );
  }
  if (!info.replaces) return null;
  const { orderNumber, changes } = info.replaces;
  return (
    <div className="mt-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
      <div className="font-medium">Revised order: replaces {orderNumber}</div>
      {changes.length === 0 ? (
        <div className="mt-0.5 text-muted-foreground">Same medicines and quantities as before.</div>
      ) : (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
          {changes.slice(0, 8).map((change) => (
            <li key={`${change.kind}-${change.productId}`}>{describeRevisionChange(change)}</li>
          ))}
          {changes.length > 8 && <li>and {changes.length - 8} more change(s)</li>}
        </ul>
      )}
    </div>
  );
}

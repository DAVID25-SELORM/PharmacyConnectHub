import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

export type OrderDraftItem = {
  product_id: string;
  product_name: string;
  quantity: number;
  purchase_category: string | null;
};

export type OrderDraft = {
  id: string;
  wholesaler_id: string;
  wholesaler_name: string;
  source_order_id: string;
  source_order_number: string;
  origin: "recalled" | "cancelled";
  cancellation_reason: string | null;
  created_at: string;
  items: OrderDraftItem[];
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabase as any;

function messageOf(error: { message?: string } | null, fallback: string) {
  return error?.message?.trim() ? error.message : fallback;
}

/**
 * Orders the pharmacy called back, or that a wholesaler cancelled and the pharmacy wants to change and send again.
 * Each draft is a list of lines; it is changed in the normal cart and sent through the normal checkout.
 */
export function useOrderDrafts(pharmacyId: string | null) {
  const [drafts, setDrafts] = useState<OrderDraft[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!pharmacyId) return;
    const { data, error } = await db()
      .from("order_drafts")
      .select(
        "id,wholesaler_id,source_order_id,source_order_number,origin,cancellation_reason,created_at,wholesaler:businesses!order_drafts_wholesaler_id_fkey(name),order_draft_items(product_id,product_name,quantity,purchase_category)",
      )
      .eq("pharmacy_id", pharmacyId)
      .order("created_at", { ascending: false });
    setLoading(false);
    if (error) {
      // Before the database change is applied the table does not exist: show no drafts rather than an error.
      setDrafts([]);
      return;
    }
    setDrafts(
      (data ?? []).map(
        (
          row: Omit<OrderDraft, "items" | "wholesaler_name"> & {
            wholesaler: { name: string } | null;
            order_draft_items: OrderDraftItem[] | null;
          },
        ) => ({
          id: row.id,
          wholesaler_id: row.wholesaler_id,
          wholesaler_name: row.wholesaler?.name ?? "Wholesaler",
          source_order_id: row.source_order_id,
          source_order_number: row.source_order_number,
          origin: row.origin,
          cancellation_reason: row.cancellation_reason,
          created_at: row.created_at,
          items: (row.order_draft_items ?? []).map((item) => ({
            ...item,
            quantity: Number(item.quantity),
          })),
        }),
      ),
    );
  }, [pharmacyId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Calls back an order the wholesaler has not accepted. Returns true when it worked. */
  const recall = async (orderId: string, orderNumber: string) => {
    const { error } = await db().rpc("recall_order", { p_order_id: orderId });
    if (error) {
      toast.error(messageOf(error, `We couldn't call back order ${orderNumber}.`));
      return false;
    }
    toast.success(
      `Order ${orderNumber} called back. It is saved as a draft: open it in your cart, change it, then send it again.`,
    );
    await reload();
    return true;
  };

  /** Turns a cancelled order into a draft (or finds the one already made). */
  const draftFromCancelled = async (orderId: string, orderNumber: string) => {
    const { error } = await db().rpc("create_order_draft", { p_order_id: orderId });
    if (error) {
      toast.error(messageOf(error, `We couldn't make a draft from order ${orderNumber}.`));
      return false;
    }
    toast.success(`Order ${orderNumber} is ready to change. Find it under "Orders to send again".`);
    await reload();
    return true;
  };

  const discard = async (draft: OrderDraft) => {
    const { error } = await db().rpc("discard_order_draft", { p_draft_id: draft.id });
    if (error) {
      toast.error(messageOf(error, "We couldn't discard this draft."));
      return false;
    }
    toast.success(`Draft of order ${draft.source_order_number} discarded.`);
    await reload();
    return true;
  };

  return { drafts, loading, reload, recall, draftFromCancelled, discard };
}

export type OrderDraftsApi = ReturnType<typeof useOrderDrafts>;

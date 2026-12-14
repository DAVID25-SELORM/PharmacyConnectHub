import { useState } from "react";
import { PencilLine, ShoppingCart, Trash2, Undo2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { OrderDraft } from "@/hooks/use-order-drafts";

/**
 * "Orders to send again": orders the pharmacy called back, or that a wholesaler cancelled, kept as drafts until
 * they are opened in the cart, changed and placed again (or discarded).
 */
export function OrderDraftsPanel({
  drafts,
  canEdit,
  onOpen,
  onDiscard,
}: {
  drafts: OrderDraft[];
  canEdit: boolean;
  onOpen: (draft: OrderDraft) => Promise<void>;
  onDiscard: (draft: OrderDraft) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<OrderDraft | null>(null);
  if (drafts.length === 0) return null;

  return (
    <Card className="mb-6 border-amber-300/70 bg-amber-50/40 p-4 dark:bg-amber-950/10">
      <div className="flex items-center gap-2">
        <PencilLine className="h-4 w-4 text-amber-700 dark:text-amber-400" />
        <h2 className="font-display text-base font-semibold">Orders to send again</h2>
        <span className="text-xs text-muted-foreground">({drafts.length})</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Open a draft in your cart, change it there, then place the order. The wholesaler sees it as
        a revised order and what changed.
      </p>
      <ul className="mt-3 space-y-2">
        {drafts.map((draft) => {
          const units = draft.items.reduce((sum, item) => sum + item.quantity, 0);
          return (
            <li
              key={draft.id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-background p-3"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  Order {draft.source_order_number} · {draft.wholesaler_name}
                </div>
                <div className="text-xs text-muted-foreground">
                  {draft.origin === "recalled"
                    ? "Called back by your team"
                    : `Cancelled by the wholesaler${draft.cancellation_reason ? `: ${draft.cancellation_reason}` : ""}`}
                  {" · "}
                  {draft.items.length} item(s) · {units} unit(s)
                </div>
                <div className="mt-1 truncate text-xs text-muted-foreground">
                  {draft.items
                    .slice(0, 4)
                    .map((item) => `${item.product_name} × ${item.quantity}`)
                    .join(", ")}
                  {draft.items.length > 4 ? `, +${draft.items.length - 4} more` : ""}
                </div>
              </div>
              {canEdit && (
                <div className="flex shrink-0 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy === draft.id}
                    aria-label={`Open order ${draft.source_order_number} in the cart`}
                    onClick={async () => {
                      setBusy(draft.id);
                      try {
                        await onOpen(draft);
                      } finally {
                        setBusy(null);
                      }
                    }}
                  >
                    <ShoppingCart className="mr-1 h-3.5 w-3.5" />
                    Open in cart
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy === draft.id}
                    aria-label={`Discard the draft of order ${draft.source_order_number}`}
                    onClick={() => setConfirmDiscard(draft)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <AlertDialog
        open={confirmDiscard !== null}
        onOpenChange={(open) => !open && setConfirmDiscard(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              Order {confirmDiscard?.source_order_number} stays cancelled and nothing is sent to the
              wholesaler. You can still make a new draft from it later with "Edit and resend".
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep draft</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const draft = confirmDiscard;
                setConfirmDiscard(null);
                if (draft) void onDiscard(draft);
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** "Call back to change" on an order the wholesaler has not accepted yet, with a confirmation. */
export function RecallOrderButton({
  orderNumber,
  onConfirm,
}: {
  orderNumber: string;
  onConfirm: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        aria-label={`Call back order ${orderNumber} to change it`}
        onClick={() => setOpen(true)}
      >
        <Undo2 className="mr-1 h-3.5 w-3.5" />
        Call back to change
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Call back order {orderNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              The order is withdrawn from the wholesaler before they accept it, and its lines are
              kept as a draft under "Orders to send again". Open the draft in your cart, change it,
              and place it again. If you never send it, it stays a draft and nothing is ordered.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the order</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                setOpen(false);
                setBusy(true);
                try {
                  await onConfirm();
                } finally {
                  setBusy(false);
                }
              }}
            >
              Call back
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

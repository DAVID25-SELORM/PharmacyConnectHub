import { useState } from "react";
import { Hospital, Loader2, Pill, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { facilityKindChanges, type FacilityKindChange } from "@/lib/business-kind";
import { setFacilityKind, type BusinessType } from "@/lib/business-type-change";
import type { FacilityKind } from "@/lib/business-kind";

type Props = {
  businessId: string;
  businessName: string;
  currentType: BusinessType;
  facilityKind: FacilityKind | null | undefined;
  onChanged: () => void | Promise<void>;
};

const ICONS = { hospital_clinic: Hospital, otc_medicine_seller: Pill, pharmacy: Store } as const;

/**
 * Admin-only. Changes which kind of buyer a pharmacy-type business is. A hospital or clinic is
 * only a label; an OTC medicine seller is restricted to approved medicines.
 */
export function FacilityKindButton({
  businessId,
  businessName,
  currentType,
  facilityKind,
  onChanged,
}: Props) {
  const [change, setChange] = useState<FacilityKindChange | null>(null);
  const [busy, setBusy] = useState(false);

  if (currentType !== "pharmacy") {
    return null;
  }

  const confirm = async () => {
    if (!change) return;
    setBusy(true);
    const { error } = await setFacilityKind(businessId, change.target);
    setBusy(false);

    if (error) {
      toast.error(error);
      return;
    }

    toast.success(`${businessName} is now ${change.now}`);
    setChange(null);
    await onChanged();
  };

  return (
    <>
      {facilityKindChanges(facilityKind ?? null, businessName).map((option) => {
        const Icon = ICONS[option.target ?? "pharmacy"];
        return (
          <Button key={option.button} variant="ghost" size="sm" onClick={() => setChange(option)}>
            <Icon className="h-4 w-4" />
            {option.button}
          </Button>
        );
      })}

      <Dialog open={change !== null} onOpenChange={(open) => !open && setChange(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{change?.title}</DialogTitle>
            <DialogDescription>{change?.explanation}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChange(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="hero" onClick={confirm} disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

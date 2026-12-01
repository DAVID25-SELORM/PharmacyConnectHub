import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  formatDay,
  loadOtcLicence,
  otcLicenceState,
  verifyOtcLicence,
  type OtcLicence,
} from "@/lib/otc";

const STATE_TEXT = {
  missing: "Licence not verified. This seller cannot order.",
  number_changed: "The licence number changed after it was checked. This seller cannot order.",
  expired: "The verified licence has expired. This seller cannot order.",
  current: "Licence verified.",
} as const;

/** Admin only. Records that the licence document was checked, and until when it is valid. */
export function OtcLicencePanel({
  businessId,
  licenceNumber,
}: {
  businessId: string;
  licenceNumber: string | null;
}) {
  const [licence, setLicence] = useState<OtcLicence | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expiresOn, setExpiresOn] = useState("");
  const [busy, setBusy] = useState(false);
  const today = new Date().toISOString().slice(0, 10);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setLicence(await loadOtcLicence(businessId));
      setReady(true);
    } catch {
      setFailed(true);
    }
  }, [businessId]);

  useEffect(() => {
    setReady(false);
    setExpiresOn("");
    void load();
  }, [load]);

  const save = async () => {
    if (!expiresOn) return toast.error("Enter the expiry date shown on the licence.");
    setBusy(true);
    const { error } = await verifyOtcLicence(businessId, expiresOn);
    setBusy(false);
    if (error) return toast.error(error);
    toast.success("Licence recorded");
    setExpiresOn("");
    await load();
  };

  if (failed) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not load the OTC licence record.{" "}
        <button type="button" className="underline" onClick={() => void load()}>
          Try again
        </button>
      </p>
    );
  }
  if (!ready) return <p className="text-sm text-muted-foreground">Loading OTC licence...</p>;

  const state = otcLicenceState(licence, licenceNumber, today);
  const inputId = `otc-expiry-${businessId}`;
  return (
    <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50/60 p-3 text-sm text-amber-950">
      <div className="font-medium">OTC medicine seller licence</div>
      <p>
        {STATE_TEXT[state]}
        {licence && state === "current" ? ` Expires ${formatDay(licence.expires_on)}.` : ""}
      </p>
      <p className="text-xs">
        Check the uploaded licence shows number <strong>{licenceNumber || "(none)"}</strong> and
        covers OTC medicine selling, then enter its expiry date.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={inputId} className="text-xs">
            Expiry date on the licence
          </Label>
          <Input
            id={inputId}
            type="date"
            min={today}
            value={expiresOn}
            onChange={(event) => setExpiresOn(event.target.value)}
            className="w-44 bg-background"
          />
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {licence ? "Update verification" : "Record verification"}
        </Button>
      </div>
    </div>
  );
}

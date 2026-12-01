import { useEffect, useState } from "react";
import { Info, ShieldAlert } from "lucide-react";
import { isOtcSeller } from "@/lib/business-kind";
import { loadOtcStatus, otcNotice, type OtcNotice } from "@/lib/otc";
import type { Business } from "@/hooks/use-session";

/** Tells an OTC medicine seller what it can order, or why it cannot order yet. */
export function OtcOrderingNotice({ business }: { business: Business }) {
  const restricted = isOtcSeller(business);
  const [notice, setNotice] = useState<OtcNotice | null>(null);

  useEffect(() => {
    setNotice(null);
    if (!restricted) return;
    let cancelled = false;
    loadOtcStatus(business.id).then(
      (status) => {
        if (!cancelled && status.is_otc_seller) setNotice(otcNotice(status));
      },
      () => {
        if (!cancelled) {
          setNotice({
            tone: "blocked",
            title: "OTC medicine seller account",
            detail:
              "We could not check your ordering status. Orders are still checked when you place them.",
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [business.id, restricted]);

  if (!restricted || !notice) return null;

  const blocked = notice.tone === "blocked";
  const Icon = blocked ? ShieldAlert : Info;
  return (
    <div
      role={blocked ? "alert" : "status"}
      data-testid="otc-ordering-notice"
      className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
        blocked
          ? "border-amber-300 bg-amber-50 text-amber-900"
          : "border-sky-200 bg-sky-50 text-sky-900"
      }`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <div className="font-semibold">{notice.title}</div>
        <p className="mt-0.5">{notice.detail}</p>
      </div>
    </div>
  );
}

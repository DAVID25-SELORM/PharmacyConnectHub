/**
 * OTC medicine sellers. The database enforces what they may order; these helpers only let the
 * screens explain it. See supabase/migrations/20261219100000_otc_medicine_sellers.sql.
 */
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabase as any;

export type OtcStatus =
  | { is_otc_seller: false }
  | {
      is_otc_seller: true;
      block_reason: string | null;
      licence_expires_on: string | null;
      approved_product_count: number;
    };

export type OtcNotice = { tone: "info" | "blocked"; title: string; detail: string };

/** What an OTC seller is told about ordering. */
export function otcNotice(status: Extract<OtcStatus, { is_otc_seller: true }>): OtcNotice {
  if (status.block_reason) {
    return {
      tone: "blocked",
      title: "You cannot place orders yet",
      detail: `${status.block_reason} A platform admin checks the account and its licence before ordering opens.`,
    };
  }
  if (status.approved_product_count === 0) {
    return {
      tone: "blocked",
      title: "No medicines are available to your account yet",
      detail:
        "Medicines appear here after the platform admin approves them for OTC medicine sellers.",
    };
  }
  return {
    tone: "info",
    title: "OTC medicine seller account",
    detail: `You see and can order only medicines approved for OTC medicine sellers. Your licence is verified until ${formatDay(status.licence_expires_on)}.`,
  };
}

/** "2027-03-31" as "31 Mar 2027", without a time zone moving the day. */
export function formatDay(day: string | null) {
  if (!day) return "an unrecorded date";
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export async function loadOtcStatus(businessId: string): Promise<OtcStatus> {
  const { data, error } = await db().rpc("otc_ordering_status", { p_business_id: businessId });
  if (error) throw new Error(error.message);
  return data as OtcStatus;
}

/**
 * False until the database supports OTC sellers. The sign-up screens must not offer the option
 * before then, because an older database would register the account as an unrestricted pharmacy.
 */
export function useOtcSignupAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(db().rpc("otc_seller_signup_available")).then(
      (result: { data: unknown; error: unknown }) => {
        if (!cancelled) setAvailable(!result.error && result.data === true);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return available;
}

export type OtcProductRow = {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  form: string | null;
  pack_size: string | null;
  active: boolean;
  wholesaler_name: string;
  basis: string | null;
  approved_at: string | null;
  /** Why the database refuses to approve this product ("an antibiotic"), or null. */
  excluded_reason?: string | null;
};

export type OtcProductPage = { total: number; approved_total: number; rows: OtcProductRow[] };

/**
 * Antibiotics and prescription-only medicines cannot be approved for OTC medicine sellers. The
 * database refuses them; this only lets the screen leave them unselectable. An approved product is
 * always selectable so that its approval can be withdrawn.
 */
export function otcRowSelectable(row: Pick<OtcProductRow, "excluded_reason" | "approved_at">) {
  return !row.excluded_reason || Boolean(row.approved_at);
}

export type OtcFilter = "all" | "approved" | "not_approved";

export async function listOtcProducts(args: {
  search: string;
  filter: OtcFilter;
  limit: number;
  offset: number;
}): Promise<OtcProductPage> {
  const { data, error } = await db().rpc("admin_list_otc_products", {
    p_search: args.search || null,
    p_filter: args.filter,
    p_limit: args.limit,
    p_offset: args.offset,
  });
  if (error) throw new Error(error.message);
  return data as OtcProductPage;
}

export async function setOtcProducts(productIds: string[], approved: boolean, basis: string) {
  const { data, error } = await db().rpc("admin_set_otc_products", {
    p_product_ids: productIds,
    p_approved: approved,
    p_basis: basis.trim() || null,
  });
  return { changed: Number(data) || 0, error: (error?.message as string | undefined) ?? null };
}

export type OtcLicence = { licence_number: string; expires_on: string; verified_at: string };

/** Admin only: the licence record, or null when none has been verified. */
export async function loadOtcLicence(businessId: string): Promise<OtcLicence | null> {
  const { data, error } = await db()
    .from("otc_seller_licences")
    .select("licence_number, expires_on, verified_at")
    .eq("business_id", businessId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as OtcLicence | null) ?? null;
}

export async function verifyOtcLicence(businessId: string, expiresOn: string) {
  const { error } = await db().rpc("admin_set_otc_licence", {
    p_business_id: businessId,
    p_expires_on: expiresOn,
  });
  return { error: (error?.message as string | undefined) ?? null };
}

export type OtcLicenceState = "missing" | "number_changed" | "expired" | "current";

export function otcLicenceState(
  licence: OtcLicence | null,
  currentNumber: string | null,
  today: string,
): OtcLicenceState {
  if (!licence) return "missing";
  if (licence.licence_number !== (currentNumber ?? "").trim()) return "number_changed";
  return licence.expires_on < today ? "expired" : "current";
}

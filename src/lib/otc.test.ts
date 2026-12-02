import { describe, expect, it } from "vitest";
import { buildNavGroups } from "@/lib/app-nav";
import {
  businessKindLabel,
  facilityKindChanges,
  isHospitalOrClinic,
  isOtcSeller,
  licenceUploadPrompt,
  pharmacyLicenceLabel,
} from "@/lib/business-kind";
import { buildVerificationChecklist } from "@/lib/onboarding-checklist";
import {
  exclusionTermError,
  formatDay,
  normalizeExclusionTerm,
  otcLicenceState,
  otcNotice,
  otcRowSelectable,
} from "@/lib/otc";
import { buildSignupPayload } from "@/lib/signup-payload";

const otc = { type: "pharmacy", facility_kind: "otc_medicine_seller" } as const;

describe("OTC medicine seller account kind", () => {
  it("is its own kind of pharmacy-type buyer", () => {
    expect(isOtcSeller(otc)).toBe(true);
    expect(isHospitalOrClinic(otc)).toBe(false);
    expect(businessKindLabel(otc)).toBe("OTC medicine seller");
    expect(isOtcSeller({ type: "wholesaler", facility_kind: "otc_medicine_seller" })).toBe(false);
    expect(isOtcSeller({ type: "pharmacy" })).toBe(false);
  });

  it("asks for the OTC medicine seller licence", () => {
    expect(licenceUploadPrompt(otc)).toContain("OTC medicine seller license");
    expect(pharmacyLicenceLabel(otc)).toBe("Pharmacy Council License (OTC medicine seller)");
  });

  it("has no superintendent pharmacist step when verifying the account", () => {
    const business = {
      type: "pharmacy" as const,
      name: "Test OTC Shop",
      license_number: "OTC-001",
      phone: "0241234567",
      public_email: "shop@example.com",
      city: "Accra",
      region: "Greater Accra",
      address: null,
      owner_is_superintendent: true,
      superintendent_name: null,
      verification_status: "pending" as const,
      rejection_reason: null,
    };
    const keys = (facility_kind: "otc_medicine_seller" | null) =>
      buildVerificationChecklist({
        business: { ...business, facility_kind },
        uploadedDocTypes: [],
        requiredDocs: [],
      }).map((step) => step.key);
    expect(keys(null)).toContain("superintendent");
    expect(keys("otc_medicine_seller")).not.toContain("superintendent");
  });

  it("has no quote requests in its menu, and a pharmacy still does", () => {
    const ids = (otcSeller: boolean) =>
      buildNavGroups({ kind: "pharmacy", staffRole: "owner", isPlatformAdmin: false, otcSeller })
        .flatMap((group) => group.items)
        .map((item) => item.id);
    expect(ids(false)).toContain("rfqs");
    expect(ids(true)).not.toContain("rfqs");
    expect(ids(true)).toEqual(ids(false).filter((id) => id !== "rfqs"));
  });

  it("gives admins a screen for the approved medicine list", () => {
    const admin = buildNavGroups({ kind: "admin", isPlatformAdmin: true })
      .flatMap((group) => group.items)
      .map((item) => item.to);
    expect(admin).toContain("/admin/otc");
  });
});

describe("changing the kind of a business", () => {
  it("warns that going back to pharmacy lifts the restrictions", () => {
    const [only, ...rest] = facilityKindChanges("otc_medicine_seller", "Test Shop");
    expect(rest).toHaveLength(0);
    expect(only.target).toBeNull();
    expect(only.explanation).toContain("LIFTS the OTC restrictions");
    expect(only.explanation).toContain("back to review");
  });

  it("offers hospital and OTC seller to an ordinary pharmacy", () => {
    expect(facilityKindChanges(null, "Test").map((change) => change.target)).toEqual([
      "hospital_clinic",
      "otc_medicine_seller",
    ]);
    expect(facilityKindChanges("hospital_clinic", "Test").map((change) => change.target)).toEqual([
      null,
      "otc_medicine_seller",
    ]);
  });
});

describe("what an OTC seller is told", () => {
  const base = {
    is_otc_seller: true as const,
    block_reason: null,
    licence_expires_on: "2027-03-31",
    approved_product_count: 4,
  };

  it("explains why ordering is blocked", () => {
    const notice = otcNotice({ ...base, block_reason: "The verified licence has expired." });
    expect(notice.tone).toBe("blocked");
    expect(notice.detail).toContain("The verified licence has expired.");
  });

  it("says so when nothing is approved yet", () => {
    expect(otcNotice({ ...base, approved_product_count: 0 }).tone).toBe("blocked");
  });

  it("shows the licence date when ordering is open", () => {
    const notice = otcNotice(base);
    expect(notice.tone).toBe("info");
    expect(notice.detail).toContain("31 Mar 2027");
    expect(formatDay(null)).toBe("an unrecorded date");
  });
});

describe("admin view of an OTC licence", () => {
  const licence = { licence_number: "LIC-1", expires_on: "2027-01-31", verified_at: "x" };

  it("covers missing, changed, expired and current", () => {
    expect(otcLicenceState(null, "LIC-1", "2027-01-01")).toBe("missing");
    expect(otcLicenceState(licence, "LIC-2", "2027-01-01")).toBe("number_changed");
    expect(otcLicenceState(licence, " LIC-1 ", "2027-01-31")).toBe("current");
    expect(otcLicenceState(licence, "LIC-1", "2027-02-01")).toBe("expired");
  });
});

describe("OTC sign-up", () => {
  const form = {
    businessEmail: "shop@example.com",
    businessName: "Test OTC Shop",
    businessPhone: "0241234567",
    city: "Accra",
    gpsAddress: "",
    licenseNumber: "OTC-001",
    locationDescription: "",
    ownerEmail: "owner@example.com",
    ownerFullName: "Test Owner",
    ownerIsSuperintendent: false,
    ownerPhone: "0201112223",
    region: "Greater Accra",
    superintendentEmail: "",
    superintendentName: "",
    superintendentPhone: "",
    workingHours: "",
  };

  it("sends the kind and never separate superintendent pharmacist details", () => {
    const { metadata } = buildSignupPayload(form, "pharmacy", "otc_medicine_seller");
    expect(metadata.facility_kind).toBe("otc_medicine_seller");
    expect(metadata.role).toBe("pharmacy");
    expect(metadata.owner_is_superintendent).toBe(true);
    expect(metadata.superintendent_name).toBe("Test Owner");
  });
});

describe("excluded products on the OTC approval screen", () => {
  it("cannot be selected for approval", () => {
    expect(otcRowSelectable({ excluded_reason: "an antibiotic", approved_at: null })).toBe(false);
    expect(
      otcRowSelectable({ excluded_reason: "a prescription-only medicine", approved_at: null }),
    ).toBe(false);
  });

  it("leaves ordinary products selectable", () => {
    expect(otcRowSelectable({ excluded_reason: null, approved_at: null })).toBe(true);
    expect(otcRowSelectable({ approved_at: null })).toBe(true);
  });

  it("keeps an approved product selectable so its approval can be withdrawn", () => {
    expect(
      otcRowSelectable({ excluded_reason: "an antibiotic", approved_at: "2026-12-02T09:00:00Z" }),
    ).toBe(true);
  });
});

describe("OTC exclusion words", () => {
  it("cleans a word the way the database does", () => {
    expect(normalizeExclusionTerm("  Zinc   SULFATE ")).toBe("zinc sulfate");
  });

  it("accepts letters, numbers, spaces and hyphens, 4 to 60 characters", () => {
    expect(exclusionTermError("insulin")).toBeNull();
    expect(exclusionTermError("co-trimoxazole")).toBeNull();
    expect(exclusionTermError("iv fluid")).toBeNull();
    expect(exclusionTermError("abc")).toBe("Use at least 4 letters.");
    expect(exclusionTermError("bad;word")).toContain("letters, numbers");
    expect(exclusionTermError("-leading")).toContain("letters, numbers");
    expect(exclusionTermError("a".repeat(61))).toContain("up to 60");
  });
});

export type FacilityKind = "hospital_clinic" | "otc_medicine_seller";

type KindSource = {
  type: "pharmacy" | "wholesaler";
  facility_kind?: FacilityKind | null;
};

/**
 * A hospital or clinic is a buyer that works like a pharmacy, so its type stays "pharmacy" and
 * facility_kind says which kind of buyer it is. Everything keyed on type keeps working for it.
 */
export function isHospitalOrClinic(business: KindSource) {
  return business.type === "pharmacy" && business.facility_kind === "hospital_clinic";
}

/**
 * An OTC medicine seller also has type "pharmacy", but unlike a hospital or clinic it is
 * restricted: the database lets it order only medicines approved for OTC medicine sellers.
 */
export function isOtcSeller(business: KindSource) {
  return business.type === "pharmacy" && business.facility_kind === "otc_medicine_seller";
}

export type FacilityKindChange = {
  target: FacilityKind | null;
  button: string;
  title: string;
  explanation: string;
  /** Completes "<business> is now ...". */
  now: string;
};

/** The changes an admin may make to a pharmacy-type business, with what each one does. */
export function facilityKindChanges(
  current: FacilityKind | null,
  name: string,
): FacilityKindChange[] {
  const toPharmacy: FacilityKindChange = {
    target: null,
    button: "Mark as pharmacy",
    title: "Mark as a pharmacy?",
    explanation:
      current === "otc_medicine_seller"
        ? `This LIFTS the OTC restrictions: as a pharmacy, ${name} could order any medicine. Its licence verification is removed, and if it is approved it goes back to review so you can check its pharmacy licence.`
        : `${name} will be shown as a pharmacy. It keeps its approval, orders, stock and RFQs. Only the label changes.`,
    now: "a pharmacy",
  };
  const toClinic: FacilityKindChange = {
    target: "hospital_clinic",
    button: "Mark as hospital / clinic",
    title: "Mark as a hospital / clinic?",
    explanation: `${name} will be shown as a hospital / clinic. It keeps its approval, orders, stock and RFQs. Only the label changes.`,
    now: "a hospital / clinic",
  };
  const toOtc: FacilityKindChange = {
    target: "otc_medicine_seller",
    button: "Mark as OTC seller",
    title: "Mark as an OTC medicine seller?",
    explanation: `This RESTRICTS ${name}: it will see and order only medicines approved for OTC sellers, cannot send quote requests, and cannot order until you verify its licence. Undispatched orders with other medicines will not be able to proceed.`,
    now: "an OTC medicine seller",
  };

  if (current === "otc_medicine_seller") return [toPharmacy];
  if (current === "hospital_clinic") return [toPharmacy, toOtc];
  return [toClinic, toOtc];
}

/** What to call the business in the interface. */
export function businessKindLabel(business: KindSource) {
  if (business.type === "wholesaler") {
    return "Wholesaler";
  }
  if (isOtcSeller(business)) return "OTC medicine seller";
  return isHospitalOrClinic(business) ? "Hospital / clinic" : "Pharmacy";
}

/** The same, for the middle of a sentence: "your pharmacy", "your hospital or clinic". */
export function businessKindNoun(business: KindSource) {
  if (business.type === "wholesaler") {
    return "wholesale business";
  }
  if (isOtcSeller(business)) return "OTC medicine shop";
  return isHospitalOrClinic(business) ? "hospital or clinic" : "pharmacy";
}

/**
 * What an unapproved business is asked to upload. A hospital or clinic needs the same Pharmacy
 * Council licence as a pharmacy: the one for its own pharmacy or dispensary.
 */
export function licenceUploadPrompt(business: KindSource) {
  if (business.type === "wholesaler") {
    return "Upload your wholesale license to start receiving orders.";
  }
  if (isOtcSeller(business)) {
    return "Upload your Pharmacy Council OTC medicine seller license so it can be verified.";
  }
  return isHospitalOrClinic(business)
    ? "Upload the Pharmacy Council license for your facility's pharmacy or dispensary to start ordering."
    : "Upload your Pharmacy Council license to start ordering.";
}

/** The label of the Pharmacy Council licence on the document upload page. */
export function pharmacyLicenceLabel(business: KindSource) {
  if (isOtcSeller(business)) return "Pharmacy Council License (OTC medicine seller)";
  return isHospitalOrClinic(business)
    ? "Pharmacy Council License (facility pharmacy or dispensary)"
    : "Pharmacy Council License";
}

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const select = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc,
    from: () => ({ select: () => ({ order: select }) }),
  },
}));

import { OtcExclusionWords } from "./OtcExclusionWords";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let host: HTMLDivElement;
let root: Root;
const onChanged = vi.fn();

const words = [
  { term: "amoxicillin", reason: "antibiotic", added_at: "2026-12-02T10:00:00Z" },
  { term: "insulin", reason: "prescription_only", added_at: "2026-12-02T10:00:00Z" },
];

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  rpc.mockReset();
  select.mockReset();
  onChanged.mockReset();
  select.mockResolvedValue({ data: words, error: null });
  await act(async () => root.render(<OtcExclusionWords onChanged={onChanged} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const byId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => el!.click());
  await flush();
};
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
  expect(el).not.toBeNull();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const openDialog = async () => {
  const opener = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Excluded words",
  );
  await click(opener ?? null);
};

it("lists the words under antibiotic and prescription-only", async () => {
  await openDialog();
  const text = document.body.textContent ?? "";
  expect(text).toContain("Antibiotic (1)");
  expect(text).toContain("Prescription-only (1)");
  expect(byId("otc-word-remove-amoxicillin")).not.toBeNull();
  expect(byId("otc-word-remove-insulin")).not.toBeNull();
});

it("shows what a new word would match before adding it, then adds it", async () => {
  await openDialog();
  rpc.mockResolvedValueOnce({
    data: { term: "zinc sulfate", products: 4, approved: 2, already_listed: false },
    error: null,
  });
  await typeInto(byId("otc-word-input") as HTMLInputElement, "  Zinc   Sulfate ");
  await click(byId("otc-word-check"));

  expect(rpc).toHaveBeenCalledWith("admin_preview_otc_exclusion_term", { p_term: "zinc sulfate" });
  const preview = byId("otc-word-preview")?.textContent ?? "";
  expect(preview).toContain("matches 4 products");
  expect(preview).toContain("2 of them are approved today and will be withdrawn");
  expect(rpc).toHaveBeenCalledTimes(1);

  rpc.mockResolvedValueOnce({ data: { term: "zinc sulfate", withdrawn: 2 }, error: null });
  await click(byId("otc-word-confirm"));
  expect(rpc).toHaveBeenLastCalledWith("admin_add_otc_excluded_term", {
    p_term: "zinc sulfate",
    p_reason: "antibiotic",
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(byId("otc-word-preview")).toBeNull();
});

it("refuses a word that is too short without asking the database", async () => {
  await openDialog();
  await typeInto(byId("otc-word-input") as HTMLInputElement, "ab");
  await click(byId("otc-word-check"));
  expect(byId("otc-word-problem")?.textContent).toContain("at least 4 letters");
  expect(rpc).not.toHaveBeenCalled();
});

it("says so when the word is already listed", async () => {
  await openDialog();
  rpc.mockResolvedValueOnce({
    data: { term: "insulin", products: 3, approved: 0, already_listed: true },
    error: null,
  });
  await typeInto(byId("otc-word-input") as HTMLInputElement, "insulin");
  await click(byId("otc-word-check"));
  expect(byId("otc-word-problem")?.textContent).toContain("already on the list");
  expect(byId("otc-word-preview")).toBeNull();
});

it("needs a reason before a word is removed", async () => {
  await openDialog();
  await click(byId("otc-word-remove-insulin"));
  expect(byId("otc-remove-panel")).not.toBeNull();

  await click(byId("otc-remove-confirm"));
  expect(byId("otc-word-problem")?.textContent).toContain("Say why");
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockResolvedValueOnce({ data: null, error: null });
  await typeInto(byId("otc-remove-note") as HTMLTextAreaElement, "Pharmacist cleared this word");
  await click(byId("otc-remove-confirm"));
  expect(rpc).toHaveBeenCalledWith("admin_remove_otc_excluded_term", {
    p_term: "insulin",
    p_note: "Pharmacist cleared this word",
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("shows the database's message when a change is refused", async () => {
  await openDialog();
  await click(byId("otc-word-remove-insulin"));
  rpc.mockResolvedValueOnce({
    data: null,
    error: { message: "Only platform admins can change the OTC exclusion words." },
  });
  await typeInto(byId("otc-remove-note") as HTMLTextAreaElement, "Testing a refusal");
  await click(byId("otc-remove-confirm"));
  expect(byId("otc-word-problem")?.textContent).toContain("Only platform admins");
  expect(onChanged).not.toHaveBeenCalled();
});

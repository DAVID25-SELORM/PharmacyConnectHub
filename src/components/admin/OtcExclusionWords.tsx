import { useCallback, useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  addOtcExcludedTerm,
  exclusionTermError,
  listOtcExcludedTerms,
  normalizeExclusionTerm,
  OTC_EXCLUSION_REASON_LABEL,
  previewOtcExclusionTerm,
  removeOtcExcludedTerm,
  type OtcExcludedTerm,
  type OtcExclusionPreview,
  type OtcExclusionReason,
} from "@/lib/otc";

const REASONS: OtcExclusionReason[] = ["antibiotic", "prescription_only"];

type Pending = { term: string; reason: OtcExclusionReason; preview: OtcExclusionPreview };

/**
 * Admin only. The words that keep antibiotics and prescription-only medicines off the OTC list.
 * Adding a word also withdraws any approval it matches; removing one needs a reason.
 */
export function OtcExclusionWords({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState<OtcExcludedTerm[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [word, setWord] = useState("");
  const [reason, setReason] = useState<OtcExclusionReason>("antibiotic");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailure(null);
    try {
      setTerms(await listOtcExcludedTerms());
    } catch (error) {
      setTerms(null);
      setFailure((error as Error).message);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const reset = () => {
    setWord("");
    setProblem(null);
    setPending(null);
    setRemoving(null);
    setNote("");
  };

  const check = async () => {
    const term = normalizeExclusionTerm(word);
    const invalid = exclusionTermError(term);
    if (invalid) {
      setProblem(invalid);
      return;
    }
    setBusy(true);
    const { preview, error } = await previewOtcExclusionTerm(term);
    setBusy(false);
    if (error || !preview) {
      setProblem(error ?? "We could not check this word.");
      return;
    }
    if (preview.already_listed) {
      setProblem("This word is already on the list.");
      return;
    }
    setProblem(null);
    setPending({ term, reason, preview });
  };

  const confirmAdd = async () => {
    if (!pending) return;
    setBusy(true);
    const { withdrawn, error } = await addOtcExcludedTerm(pending.term, pending.reason);
    setBusy(false);
    if (error) {
      setProblem(error);
      setPending(null);
      return;
    }
    toast.success(
      withdrawn > 0
        ? `Added "${pending.term}". ${withdrawn} approval${withdrawn === 1 ? "" : "s"} withdrawn.`
        : `Added "${pending.term}".`,
    );
    reset();
    await load();
    onChanged();
  };

  const confirmRemove = async () => {
    if (!removing) return;
    if (note.trim().length < 5) {
      setProblem("Say why this word is being removed.");
      return;
    }
    setBusy(true);
    const { error } = await removeOtcExcludedTerm(removing, note);
    setBusy(false);
    if (error) {
      setProblem(error);
      return;
    }
    toast.success(`Removed "${removing}".`);
    reset();
    await load();
    onChanged();
  };

  const shown = (terms ?? []).filter((item) => item.term.includes(filter.trim().toLowerCase()));

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Excluded words
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Excluded words</DialogTitle>
            <DialogDescription>
              A product whose name, brand or category contains any of these words cannot be approved
              for OTC medicine sellers. Adding a word also withdraws any approval it matches.
              Removing a word lets matching products be approved again, so a pharmacist should agree
              first.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 rounded-xl border border-border p-3">
            <p className="text-sm font-medium">Add a word</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                aria-label="Word to exclude"
                data-testid="otc-word-input"
                placeholder="For example: amoxicillin, or insulin"
                value={word}
                maxLength={60}
                disabled={busy || pending !== null}
                onChange={(event) => {
                  setWord(event.target.value);
                  setProblem(null);
                }}
              />
              <div className="flex gap-2" role="group" aria-label="What the word marks">
                {REASONS.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    type="button"
                    variant={reason === value ? "secondary" : "ghost"}
                    aria-pressed={reason === value}
                    disabled={busy || pending !== null}
                    onClick={() => setReason(value)}
                  >
                    {OTC_EXCLUSION_REASON_LABEL[value]}
                  </Button>
                ))}
              </div>
              <Button
                size="sm"
                variant="hero"
                data-testid="otc-word-check"
                disabled={busy || pending !== null || word.trim() === ""}
                onClick={() => void check()}
              >
                {busy && !pending && <Loader2 className="h-4 w-4 animate-spin" />}
                Check
              </Button>
            </div>
            {pending && (
              <div
                className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm"
                data-testid="otc-word-preview"
              >
                <p>
                  <span className="font-medium">&quot;{pending.term}&quot;</span> will be listed as{" "}
                  {OTC_EXCLUSION_REASON_LABEL[pending.reason].toLowerCase()}. It matches{" "}
                  {pending.preview.products} product{pending.preview.products === 1 ? "" : "s"}.{" "}
                  {pending.preview.approved > 0
                    ? `${pending.preview.approved} of them ${pending.preview.approved === 1 ? "is" : "are"} approved today and will be withdrawn.`
                    : "None of them is approved today."}
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="hero"
                    data-testid="otc-word-confirm"
                    disabled={busy}
                    onClick={() => void confirmAdd()}
                  >
                    {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                    Add word
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setPending(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            {removing && (
              <div
                className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm"
                data-testid="otc-remove-panel"
              >
                <p>
                  Remove <span className="font-medium">&quot;{removing}&quot;</span>? Products
                  matching only this word can then be approved.
                </p>
                <Textarea
                  aria-label="Why is this word being removed?"
                  data-testid="otc-remove-note"
                  placeholder="Why is it being removed? For example, which pharmacist agreed."
                  value={note}
                  maxLength={500}
                  onChange={(event) => {
                    setNote(event.target.value);
                    setProblem(null);
                  }}
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="hero"
                    data-testid="otc-remove-confirm"
                    disabled={busy}
                    onClick={() => void confirmRemove()}
                  >
                    {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                    Remove word
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={reset}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            {problem && (
              <p role="alert" className="text-sm text-destructive" data-testid="otc-word-problem">
                {problem}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <Input
              aria-label="Search the listed words"
              placeholder="Search the list..."
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {failure ? (
              <div
                role="alert"
                className="rounded-xl border border-dashed border-border p-4 text-sm"
              >
                <p className="font-medium">We couldn&apos;t load the words.</p>
                <p className="mt-1 text-muted-foreground">{failure}</p>
                <Button className="mt-2" size="sm" variant="outline" onClick={() => void load()}>
                  Try again
                </Button>
              </div>
            ) : terms === null ? (
              <p className="text-sm text-muted-foreground" role="status">
                Loading...
              </p>
            ) : (
              REASONS.map((value) => {
                const group = shown.filter((item) => item.reason === value);
                return (
                  <div key={value}>
                    <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {OTC_EXCLUSION_REASON_LABEL[value]} ({group.length})
                    </p>
                    {group.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No words.</p>
                    ) : (
                      <ul className="flex flex-wrap gap-1.5">
                        {group.map((item) => (
                          <li
                            key={item.term}
                            className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs"
                          >
                            {item.term}
                            <button
                              type="button"
                              className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                              aria-label={`Remove word ${item.term}`}
                              data-testid={`otc-word-remove-${item.term}`}
                              disabled={busy}
                              onClick={() => {
                                setPending(null);
                                setProblem(null);
                                setNote("");
                                setRemoving(item.term);
                              }}
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

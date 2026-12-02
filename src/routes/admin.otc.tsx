import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { DashboardHeader } from "@/components/DashboardShell";
import { AdminNav } from "@/components/admin/AdminNav";
import { OtcExclusionWords } from "@/components/admin/OtcExclusionWords";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  formatDay,
  listOtcProducts,
  otcRowSelectable,
  setOtcProducts,
  type OtcFilter,
  type OtcProductPage,
} from "@/lib/otc";

export const Route = createFileRoute("/admin/otc")({
  head: () => ({ meta: [{ title: "OTC medicines - Drugxone" }] }),
  component: OtcMedicinesPage,
});

const PAGE_SIZE = 25;
const FILTERS: Array<{ value: OtcFilter; label: string }> = [
  { value: "all", label: "All products" },
  { value: "approved", label: "Approved" },
  { value: "not_approved", label: "Not approved" },
];

function OtcMedicinesPage() {
  const [search, setSearch] = useState("");
  const debounced = useDebouncedValue(search.trim(), 300);
  const [filter, setFilter] = useState<OtcFilter>("all");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<OtcProductPage | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<"approve" | "withdraw" | null>(null);
  const [basis, setBasis] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setPage(0), [debounced, filter]);
  // A selection never carries over to rows that are no longer on screen.
  useEffect(() => setSelected(new Set()), [debounced, filter, page]);

  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      setData(
        await listOtcProducts({
          search: debounced,
          filter,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        }),
      );
    } catch (error) {
      setData(null);
      setFailure((error as Error).message);
    } finally {
      setLoading(false);
    }
  }, [debounced, filter, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = data?.rows ?? [];
  const selectableRows = rows.filter(otcRowSelectable);
  const chosen = selectableRows.filter((row) => selected.has(row.id));
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const allChosen = selectableRows.length > 0 && chosen.length === selectableRows.length;

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const apply = async () => {
    if (!action) return;
    const approving = action === "approve";
    if (approving && basis.trim().length < 5) {
      toast.error("Say what the approval is based on.");
      return;
    }
    setBusy(true);
    const { changed, error } = await setOtcProducts(
      chosen.map((row) => row.id),
      approving,
      basis,
    );
    setBusy(false);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success(
      `${changed} product${changed === 1 ? "" : "s"} ${approving ? "approved" : "withdrawn"}`,
    );
    setAction(null);
    setBasis("");
    setSelected(new Set());
    await load();
  };

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader subtitle="Admin console" />
      <AdminNav />
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-8 sm:px-6 lg:px-8">
        <div>
          <h1 className="font-display text-3xl font-bold">OTC medicines</h1>
          <p className="mt-1 max-w-3xl text-muted-foreground">
            OTC medicine sellers can see and order only the products approved here. Nothing is
            approved until you approve it. Have a pharmacist check each product against the current
            Pharmacy Council and FDA classification before approving it.
          </p>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Antibiotics and prescription-only medicines cannot be approved. The system blocks
            products it recognises as either from their name, brand or category, but it cannot
            recognise every product, so a pharmacist must still check each one.
          </p>
          {data && (
            <p className="mt-2 text-sm font-medium" data-testid="otc-approved-total">
              {data.approved_total} product{data.approved_total === 1 ? "" : "s"} approved
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search
              className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Search products"
              className="pl-9"
              placeholder="Search product, brand or wholesaler..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Approval filter">
            {FILTERS.map((item) => (
              <Button
                key={item.value}
                size="sm"
                variant={filter === item.value ? "secondary" : "ghost"}
                aria-pressed={filter === item.value}
                onClick={() => setFilter(item.value)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="hero"
            disabled={chosen.length === 0}
            onClick={() => setAction("approve")}
          >
            Approve selected ({chosen.length})
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={chosen.length === 0}
            onClick={() => setAction("withdraw")}
          >
            Withdraw approval
          </Button>
          <OtcExclusionWords onChanged={() => void load()} />
        </div>

        {loading ? (
          <div className="space-y-2" role="status" aria-label="Loading products">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : failure ? (
          <div
            role="alert"
            className="rounded-xl border border-dashed border-border p-8 text-center"
          >
            <p className="text-sm font-medium">We couldn&apos;t load the products.</p>
            <p className="mt-1 text-sm text-muted-foreground">{failure}</p>
            <Button className="mt-3" variant="outline" size="sm" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <Card className="p-10 text-center text-muted-foreground">
            <p className="font-medium text-foreground">
              {filter === "approved" && !debounced ? "Nothing is approved yet" : "Nothing matches."}
            </p>
          </Card>
        ) : (
          <Card className="relative overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th scope="col" className="w-10 p-3">
                    <Checkbox
                      aria-label="Select every product on this page"
                      checked={allChosen}
                      onCheckedChange={(on) =>
                        setSelected(
                          on === true ? new Set(selectableRows.map((row) => row.id)) : new Set(),
                        )
                      }
                    />
                  </th>
                  <th scope="col" className="p-3">
                    Product
                  </th>
                  <th scope="col" className="p-3">
                    Form and pack
                  </th>
                  <th scope="col" className="p-3">
                    Wholesaler
                  </th>
                  <th scope="col" className="p-3">
                    OTC sellers
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t align-top">
                    <td className="p-3">
                      <Checkbox
                        aria-label={`Select ${row.name} from ${row.wholesaler_name}`}
                        checked={selected.has(row.id)}
                        disabled={!otcRowSelectable(row)}
                        onCheckedChange={(on) => toggle(row.id, on === true)}
                      />
                    </td>
                    <td className="p-3">
                      <div className="font-medium">{row.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {[row.brand, row.category].filter(Boolean).join(" · ")}
                        {row.active ? "" : " · not listed"}
                      </div>
                    </td>
                    <td className="p-3">
                      {[row.form, row.pack_size].filter(Boolean).join(", ") || "-"}
                    </td>
                    <td className="p-3">{row.wholesaler_name}</td>
                    <td className="p-3">
                      {row.approved_at ? (
                        <>
                          <Badge variant="outline" className="border-emerald-300 text-emerald-800">
                            Approved
                          </Badge>
                          <div className="mt-1 max-w-xs text-xs text-muted-foreground">
                            {formatDay(row.approved_at.slice(0, 10))}: {row.basis}
                          </div>
                        </>
                      ) : row.excluded_reason ? (
                        <>
                          <Badge variant="outline" className="border-amber-300 text-amber-900">
                            Cannot be approved
                          </Badge>
                          <div
                            className="mt-1 max-w-xs text-xs text-muted-foreground"
                            data-testid="otc-excluded-reason"
                          >
                            Looks like {row.excluded_reason}.
                          </div>
                        </>
                      ) : (
                        <Badge variant="secondary">Not approved</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {!loading && !failure && (data?.total ?? 0) > PAGE_SIZE && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              Page {page + 1} of {pageCount} · {data?.total} products
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page + 1 >= pageCount}
                onClick={() => setPage((value) => value + 1)}
              >
                Next
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}

        <Dialog open={action !== null} onOpenChange={(open) => !open && setAction(null)}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>
                {action === "approve"
                  ? `Approve ${chosen.length} for OTC medicine sellers?`
                  : `Withdraw approval from ${chosen.length}?`}
              </DialogTitle>
              <DialogDescription>
                {action === "approve"
                  ? "Every OTC medicine seller with a verified licence will be able to order these products."
                  : "OTC medicine sellers will no longer see or order these products. Orders that have not been dispatched cannot proceed with them."}
              </DialogDescription>
            </DialogHeader>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-xl border border-border text-sm">
              {chosen.map((row) => (
                <li key={row.id} className="p-2">
                  <span className="font-medium">{row.name}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    {[row.brand, row.form, row.pack_size, row.wholesaler_name]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
            {action === "approve" && (
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">
                  What is this approval based on? Name the classification list or the pharmacist who
                  checked it.
                </span>
                <Textarea
                  value={basis}
                  maxLength={500}
                  onChange={(event) => setBasis(event.target.value)}
                />
              </label>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setAction(null)}>
                Cancel
              </Button>
              <Button variant="hero" disabled={busy} onClick={() => void apply()}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                {action === "approve" ? "Approve" : "Withdraw"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}

import { CreditRequestEligibility } from "@/components/credit/CreditAccountRequests";
import { reviewBusinessEvidence, type EvidenceDocument } from "@/lib/review-business-evidence";
import { Outlet, createFileRoute, Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  Edit,
  Eye,
  FileText,
  Loader2,
  Pill,
  ShieldCheck,
  ShieldX,
  Hospital,
  Store,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { DashboardHeader } from "@/components/DashboardShell";
import { ActivityDetailSheet } from "@/components/admin/ActivityDetailSheet";
import { ChangeBusinessTypeDialog } from "@/components/admin/ChangeBusinessTypeDialog";
import { FacilityKindButton } from "@/components/admin/FacilityKindButton";
import { OtcLicencePanel } from "@/components/admin/OtcLicencePanel";
import {
  businessKindLabel,
  isHospitalOrClinic,
  isOtcSeller,
  type FacilityKind,
} from "@/lib/business-kind";
import { ActivityTable } from "@/components/admin/ActivityTable";
import { AdminNav } from "@/components/admin/AdminNav";
import { ExpiryGuardCard } from "@/components/admin/ExpiryGuardCard";
import { Skeleton } from "@/components/ui/skeleton";
import type { ActivityRow } from "@/lib/activity-log";
import { useSession } from "@/hooks/use-session";
import { getIncompleteVerificationFields } from "@/lib/business-verification";
import { timeAgo, formatGHS } from "@/lib/format";
import { formatGhanaPhone, normalizeGhanaPhone } from "@/lib/ghana-phone";
import { shouldShowPrivateTeamGuidance } from "@/lib/private-team-guidance";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [{ title: "Admin - Drugxone" }],
  }),
  component: AdminPanel,
});

type Biz = {
  id: string;
  type: "pharmacy" | "wholesaler";
  facility_kind?: FacilityKind | null;
  name: string;
  license_number: string | null;
  owner_is_superintendent: boolean;
  superintendent_name: string | null;
  city: string | null;
  region: string | null;
  phone: string | null;
  address: string | null;
  public_email: string | null;
  working_hours: string | null;
  location_description: string | null;
  verification_status: "pending" | "approved" | "rejected";
  rejection_reason: string | null;
  created_at: string;
  updated_at?: string | null;
  verified_at?: string | null;
  owner_id: string;
};

type DocRow = EvidenceDocument;

type PrivateContact = {
  business_id: string;
  owner_full_name: string | null;
  owner_phone: string | null;
  owner_email: string | null;
  superintendent_full_name: string | null;
  superintendent_phone: string | null;
  superintendent_email: string | null;
};

type EditForm = {
  name: string;
  license_number: string;
  owner_is_superintendent: boolean;
  superintendent_name: string;
  city: string;
  region: string;
  phone: string;
  address: string;
  public_email: string;
  working_hours: string;
  location_description: string;
  owner_full_name: string;
  owner_phone: string;
  owner_email: string;
  superintendent_phone: string;
  superintendent_email: string;
};

type IncompleteVerificationRecord = {
  businessId: string;
  businessName: string;
  type: Biz["type"];
  verificationStatus: Biz["verification_status"];
  ownerIsSuperintendent: boolean;
  missingFields: string[];
};

function firstNonEmpty(...values: Array<string | null | undefined>) {
  for (const value of values) {
    if (value?.trim()) {
      return value;
    }
  }

  return null;
}

function buildEditForm(biz: Biz, privateContact: PrivateContact | null): EditForm {
  return {
    name: biz.name,
    license_number: biz.license_number ?? "",
    owner_is_superintendent: biz.owner_is_superintendent,
    superintendent_name:
      firstNonEmpty(privateContact?.superintendent_full_name, biz.superintendent_name) ?? "",
    city: biz.city ?? "",
    region: biz.region ?? "",
    phone: biz.phone ?? "",
    address: biz.address ?? "",
    public_email: biz.public_email ?? "",
    working_hours: biz.working_hours ?? "",
    location_description: biz.location_description ?? "",
    owner_full_name: privateContact?.owner_full_name ?? "",
    owner_phone: privateContact?.owner_phone ?? "",
    owner_email: privateContact?.owner_email ?? "",
    superintendent_phone: biz.owner_is_superintendent
      ? (privateContact?.owner_phone ?? "")
      : (privateContact?.superintendent_phone ?? ""),
    superintendent_email: biz.owner_is_superintendent
      ? (privateContact?.owner_email ?? "")
      : (privateContact?.superintendent_email ?? ""),
  };
}

function looksLikeEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="break-words text-sm">{value}</div>
    </div>
  );
}

type PlatformSummary = {
  pharmacies: { total: number; approved: number; pending: number; rejected: number };
  wholesalers: { total: number; approved: number; pending: number; rejected: number };
  resubmitted_pending: number;
  orders_total: number;
  gmv_ghs: number | string;
};

const RECENT_ACTIVITY_LIMIT = 15;

function KpiCard({
  label,
  value,
  helper,
  icon,
  loading,
}: {
  label: string;
  value: string;
  helper: string;
  icon: React.ReactNode;
  loading: boolean;
}) {
  return (
    <Card className="flex h-full flex-col justify-between p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium text-muted-foreground">{label}</div>
        <span aria-hidden="true">{icon}</span>
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-20" />
      ) : (
        <div className="mt-2 font-display text-3xl font-bold">{value}</div>
      )}
      <div className="mt-1 text-xs text-muted-foreground">{helper}</div>
    </Card>
  );
}

function AdminPanel() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { loading, user, roles, business, businesses } = useSession();
  const [businessRows, setBusinessRows] = useState<Biz[]>([]);
  const [privateContactsByBusinessId, setPrivateContactsByBusinessId] = useState<
    Record<string, PrivateContact>
  >({});
  const [incompleteVerificationRecords, setIncompleteVerificationRecords] = useState<
    IncompleteVerificationRecord[]
  >([]);
  const [summary, setSummary] = useState<PlatformSummary | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  const [recentActivity, setRecentActivity] = useState<ActivityRow[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityError, setActivityError] = useState(false);
  const [openActivityId, setOpenActivityId] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    if (!roles.includes("admin")) {
      navigate({ to: "/dashboard" });
    }
  }, [loading, navigate, roles, user]);

  const load = async () => {
    const [bizResult, privateContactsResult] = await Promise.all([
      supabase.from("businesses").select("*").order("created_at", { ascending: false }),
      supabase.from("business_private_contacts").select("*"),
    ]);

    const all = (bizResult.data as Biz[]) ?? [];
    setBusinessRows(all);

    if (!privateContactsResult.error) {
      const privateContacts = (privateContactsResult.data as PrivateContact[]) ?? [];
      const privateContactsIndex = Object.fromEntries(
        privateContacts.map((contact) => [contact.business_id, contact]),
      ) as Record<string, PrivateContact>;

      setPrivateContactsByBusinessId(privateContactsIndex);
      setIncompleteVerificationRecords(
        all
          .map((row) => {
            const missingFields = getIncompleteVerificationFields(
              row,
              privateContactsIndex[row.id] ?? null,
            );

            if (missingFields.length === 0) {
              return null;
            }

            return {
              businessId: row.id,
              businessName: row.name,
              type: row.type,
              verificationStatus: row.verification_status,
              ownerIsSuperintendent: row.owner_is_superintendent,
              missingFields,
            } satisfies IncompleteVerificationRecord;
          })
          .filter((record): record is IncompleteVerificationRecord => record !== null),
      );
    } else {
      setPrivateContactsByBusinessId({});
      setIncompleteVerificationRecords([]);
    }
  };

  // KPIs come from database aggregates, not from a client-side sample.
  const loadSummary = async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).rpc("admin_platform_summary");
    if (error || !data) {
      setSummaryError(true);
      return;
    }
    setSummaryError(false);
    setSummary(data as PlatformSummary);
  };

  // Recent Activity preview: only the newest RECENT_ACTIVITY_LIMIT events. It loads independently
  // of the rest of the page, so a slow or failing activity query never blocks the dashboard.
  const loadActivity = async () => {
    setActivityLoading(true);
    setActivityError(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).rpc("admin_list_activity", {
      p_limit: RECENT_ACTIVITY_LIMIT,
    });
    if (error) {
      setActivityError(true);
      setActivityLoading(false);
      return;
    }
    setRecentActivity(((data as ActivityRow[]) ?? []).slice(0, RECENT_ACTIVITY_LIMIT));
    setActivityLoading(false);
  };

  useEffect(() => {
    if (pathname === "/admin" && roles.includes("admin")) {
      void load();
      void loadSummary();
      void loadActivity();
    }
  }, [pathname, roles]);

  if (loading || !user || !roles.includes("admin")) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        <Pill className="h-5 w-5 animate-pulse" />
        <span className="ml-2">Loading...</span>
      </div>
    );
  }

  if (pathname !== "/admin") {
    return <Outlet />;
  }

  const pendingPharmacies = summary?.pharmacies.pending ?? 0;
  const pendingWholesalers = summary?.wholesalers.pending ?? 0;
  const pendingTotal = pendingPharmacies + pendingWholesalers;
  const attentionItems = [
    {
      label: "Pending pharmacy verification",
      count: pendingPharmacies,
      helper: "New pharmacies waiting for a decision",
    },
    {
      label: "Pending wholesaler verification",
      count: pendingWholesalers,
      helper: "New wholesalers waiting for a decision",
    },
    {
      label: "Resubmitted for review",
      count: summary?.resubmitted_pending ?? 0,
      helper: "Rejected businesses that updated their documents",
    },
    {
      label: "Incomplete verification records",
      count: incompleteVerificationRecords.length,
      helper: "Older records missing private contact details",
    },
  ].filter((item) => item.count > 0);
  const scrollToApprovals = () =>
    document.getElementById("approvals")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const pending = businessRows.filter((row) => row.verification_status === "pending");
  const approved = businessRows.filter((row) => row.verification_status === "approved");
  const rejected = businessRows.filter((row) => row.verification_status === "rejected");
  const workspaceRoute = business?.type === "wholesaler" ? "/wholesaler" : "/pharmacy";
  const showPrivateTeamGuidance = shouldShowPrivateTeamGuidance(user.email);

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader subtitle="Admin console" />
      <AdminNav />
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-bold">Admin Console</h1>
            <p className="mt-1 text-muted-foreground">
              Approve businesses, monitor platform activity, and manage platform health.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="hero" size="sm" onClick={scrollToApprovals}>
              Review Approvals
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/admin/activity">View Activity</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/admin/staff">Platform Team</Link>
            </Button>
          </div>
        </div>

        <section aria-label="Platform summary" className="my-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <KpiCard
              label="Pharmacies"
              value={summary ? String(summary.pharmacies.total) : "—"}
              helper={summary ? summary.pharmacies.approved + " approved" : "Registered pharmacies"}
              icon={<Store className="h-4 w-4 text-primary" />}
              loading={!summary && !summaryError}
            />
            <KpiCard
              label="Wholesalers"
              value={summary ? String(summary.wholesalers.total) : "—"}
              helper={
                summary ? summary.wholesalers.approved + " approved" : "Registered wholesalers"
              }
              icon={<Building2 className="h-4 w-4 text-accent" />}
              loading={!summary && !summaryError}
            />
            <KpiCard
              label="Pending Verification"
              value={summary ? String(pendingTotal) : "—"}
              helper="Requires your approval"
              icon={<ShieldX className="h-4 w-4 text-warning" />}
              loading={!summary && !summaryError}
            />
            <KpiCard
              label="Total Orders"
              value={summary ? String(summary.orders_total) : "—"}
              helper="All-time platform orders"
              icon={<FileText className="h-4 w-4 text-muted-foreground" />}
              loading={!summary && !summaryError}
            />
            <KpiCard
              label="Platform GMV"
              value={summary ? formatGHS(Number(summary.gmv_ghs)) : "—"}
              helper="Gross merchandise value"
              icon={<ShieldCheck className="h-4 w-4 text-success" />}
              loading={!summary && !summaryError}
            />
          </div>
          {summaryError && (
            <p role="alert" className="mt-2 text-xs text-muted-foreground">
              Platform totals are unavailable right now. Reload the page to try again.
            </p>
          )}
        </section>

        <Card className="mb-8 p-6" aria-labelledby="recent-activity-heading">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2
                id="recent-activity-heading"
                className="flex items-center gap-2 font-display text-xl font-bold"
              >
                <Activity className="h-5 w-5 text-primary" aria-hidden="true" />
                Recent Activity
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Latest important actions across DrugXOne.
              </p>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link to="/admin/activity">
                View All Activity
                <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
          </div>

          <div className="mt-4">
            <ActivityTable
              rows={recentActivity}
              loading={activityLoading}
              error={activityError}
              onRetry={() => void loadActivity()}
              onOpen={(row) => setOpenActivityId(row.id)}
              skeletonRows={5}
              emptyState={
                <div className="rounded-xl border border-dashed border-border p-8 text-center">
                  <p className="font-medium">No activity yet</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Platform activity will appear here as businesses, orders and admin actions are
                    recorded.
                  </p>
                </div>
              }
            />
          </div>
        </Card>

        <ActivityDetailSheet activityId={openActivityId} onClose={() => setOpenActivityId(null)} />

        <div className="mb-8">
          <ExpiryGuardCard />
        </div>

        <Card className="mb-8 p-6" aria-labelledby="needs-attention-heading">
          <h2
            id="needs-attention-heading"
            className="flex items-center gap-2 font-display text-xl font-bold"
          >
            <AlertTriangle className="h-5 w-5 text-warning" aria-hidden="true" />
            Needs Attention
          </h2>
          {attentionItems.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No pending verification reviews.</p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {attentionItems.map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-sm font-medium">
                      {item.label}: {item.count}
                    </div>
                    <div className="text-xs text-muted-foreground">{item.helper}</div>
                  </div>
                  <Button variant="outline" size="sm" asChild>
                    <Link
                      to={
                        item.label === "Incomplete verification records"
                          ? "/admin"
                          : "/admin/verification"
                      }
                    >
                      Review
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {incompleteVerificationRecords.length > 0 && (
          <Card className="mb-8 border-warning/30 bg-warning/5 p-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-warning">
                  <ShieldX className="h-4 w-4" />
                  Incomplete verification records
                </div>
                <h2 className="mt-2 font-display text-2xl font-bold">
                  {incompleteVerificationRecords.length} business
                  {incompleteVerificationRecords.length === 1 ? "" : "es"} still need private
                  contact cleanup
                </h2>
                <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
                  These are usually older records created before the new verification fields were
                  enforced. Open the matching business card below and complete the missing internal
                  details.
                </p>
              </div>
              <Badge variant="secondary" className="w-fit uppercase">
                {incompleteVerificationRecords.length} to review
              </Badge>
            </div>

            <div className="mt-4 space-y-3">
              {incompleteVerificationRecords.map((record) => (
                <div
                  key={record.businessId}
                  className="rounded-xl border border-border/70 bg-background/80 p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="font-semibold">{record.businessName}</div>
                    <Badge variant="secondary" className="uppercase">
                      {record.type}
                    </Badge>
                    <Badge
                      variant={
                        record.verificationStatus === "approved"
                          ? "default"
                          : record.verificationStatus === "rejected"
                            ? "destructive"
                            : "secondary"
                      }
                    >
                      {record.verificationStatus}
                    </Badge>
                  </div>
                  <div className="mt-2 text-sm text-muted-foreground">
                    Missing or invalid: {record.missingFields.join(", ")}
                  </div>
                  {record.type === "pharmacy" && !record.ownerIsSuperintendent && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      This pharmacy requires a separate superintendent record.
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
        )}

        <Card className="mb-8 border-border/70 p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Users className="h-4 w-4 text-primary" />
                Team Management
              </div>
              <h2 className="mt-2 font-display text-2xl font-bold">Manage platform staff</h2>
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                Platform staff live on the admin side at{" "}
                <span className="font-medium">/admin/staff</span>. Use the workspace team page for
                pharmacy or wholesaler staff.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <Button asChild variant="hero">
                <Link to="/admin/staff">
                  <ShieldCheck className="h-4 w-4" />
                  Platform team
                </Link>
              </Button>

              {business ? (
                <Button asChild variant="outline">
                  <Link to="/staff">
                    <Users className="h-4 w-4" />
                    Workspace team
                  </Link>
                </Button>
              ) : businesses.length > 0 ? (
                <Button asChild variant="outline">
                  <Link to="/dashboard">
                    <Users className="h-4 w-4" />
                    Choose workspace
                  </Link>
                </Button>
              ) : null}

              {business ? (
                <Button asChild variant="outline">
                  <Link to={workspaceRoute}>
                    Open workspace
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              ) : businesses.length > 0 ? (
                <Button asChild variant="outline">
                  <Link to="/dashboard">
                    Choose workspace
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              ) : null}
            </div>
          </div>

          {showPrivateTeamGuidance && (
            <div className="mt-4 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
              Platform staff stay on the admin side. Use the workspace route when you want to add
              staff inside a specific pharmacy or wholesaler account.
            </div>
          )}

          {!business && businesses.length === 0 && (
            <div className="mt-4 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
              Workspace team management appears after your account has a business workspace.
            </div>
          )}
        </Card>

        <div id="approvals" className="scroll-mt-24" />
        <Tabs defaultValue="pending">
          <TabsList className="mb-6">
            <TabsTrigger value="pending">Pending ({pending.length})</TabsTrigger>
            <TabsTrigger value="approved">Approved ({approved.length})</TabsTrigger>
            <TabsTrigger value="rejected">Rejected ({rejected.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="pending">
            <BusinessList
              items={pending}
              privateContactsByBusinessId={privateContactsByBusinessId}
              reload={load}
            />
          </TabsContent>
          <TabsContent value="approved">
            <BusinessList
              items={approved}
              privateContactsByBusinessId={privateContactsByBusinessId}
              reload={load}
            />
          </TabsContent>
          <TabsContent value="rejected">
            <BusinessList
              items={rejected}
              privateContactsByBusinessId={privateContactsByBusinessId}
              reload={load}
            />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function BusinessList({
  items,
  privateContactsByBusinessId,
  reload,
}: {
  items: Biz[];
  privateContactsByBusinessId: Record<string, PrivateContact>;
  reload: () => Promise<void>;
}) {
  if (items.length === 0) {
    return <Card className="p-10 text-center text-muted-foreground">Nothing here.</Card>;
  }

  return (
    <div className="space-y-3">
      {items.map((business) => (
        <BusinessCard
          key={business.id}
          biz={business}
          initialPrivateContact={privateContactsByBusinessId[business.id] ?? null}
          reload={reload}
        />
      ))}
    </div>
  );
}

function BusinessCard({
  biz,
  initialPrivateContact,
  reload,
}: {
  biz: Biz;
  initialPrivateContact: PrivateContact | null;
  reload: () => Promise<void>;
}) {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [docsReady, setDocsReady] = useState(false);
  const [docsError, setDocsError] = useState(false);
  const [docsRevision, setDocsRevision] = useState(0);
  const [privateContact, setPrivateContact] = useState<PrivateContact | null>(
    initialPrivateContact,
  );
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const [showViewDialog, setShowViewDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [editForm, setEditForm] = useState<EditForm>(() => buildEditForm(biz, null));

  useEffect(() => {
    let cancelled = false;
    setDocsReady(false);
    setDocsError(false);

    void supabase
      .from("license_documents")
      .select("*")
      .eq("business_id", biz.id)
      .order("uploaded_at", { ascending: false })
      .then((docsResult) => {
        if (cancelled) {
          return;
        }

        setDocs((docsResult.data as unknown as DocRow[]) ?? []);
        setDocsReady(!docsResult.error);
        setDocsError(Boolean(docsResult.error));
      });

    return () => {
      cancelled = true;
    };
  }, [biz.id, docsRevision]);

  useEffect(() => {
    setPrivateContact(initialPrivateContact);
  }, [initialPrivateContact]);

  useEffect(() => {
    setEditForm(buildEditForm(biz, privateContact));
  }, [biz, privateContact]);

  const openDoc = async (path: string) => {
    const { data, error } = await supabase.storage.from("licenses").createSignedUrl(path, 300);
    if (error) {
      toast.error(error.message);
      return;
    }

    window.open(data.signedUrl, "_blank");
  };

  const approve = async () => {
    setBusy(true);

    const { error } = await reviewBusinessEvidence(biz.id, "approved", docsReady ? docs : null);

    setBusy(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    toast.success(`${biz.name} approved`);
    void reload();
  };

  const reject = async () => {
    const reason = rejectReason.trim();

    if (!reason) {
      toast.error("Add a reason");
      return;
    }

    setBusy(true);

    const { error } = await reviewBusinessEvidence(
      biz.id,
      "rejected",
      docsReady ? docs : null,
      reason,
    );

    setBusy(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    toast.success(`${biz.name} rejected`);
    setShowRejectDialog(false);
    setRejectReason("");
    void reload();
  };

  const saveEdit = async () => {
    const trimmedBusinessName = editForm.name.trim();
    const trimmedOwnerFullName = editForm.owner_full_name.trim();
    const trimmedOwnerEmail = editForm.owner_email.trim().toLowerCase();
    const trimmedPublicEmail = editForm.public_email.trim().toLowerCase();
    const trimmedSuperintendentName = editForm.superintendent_name.trim();
    const trimmedSuperintendentEmail = editForm.superintendent_email.trim().toLowerCase();

    if (!trimmedBusinessName) {
      toast.error("Business name is required");
      return;
    }

    if (!trimmedOwnerFullName) {
      toast.error("Owner full name is required");
      return;
    }

    if (!looksLikeEmail(trimmedOwnerEmail)) {
      toast.error("Enter a valid owner email address");
      return;
    }

    if (trimmedPublicEmail && !looksLikeEmail(trimmedPublicEmail)) {
      toast.error("Enter a valid public business email address");
      return;
    }

    if (
      biz.type === "pharmacy" &&
      !editForm.owner_is_superintendent &&
      !trimmedSuperintendentName
    ) {
      toast.error("Superintendent pharmacist name is required");
      return;
    }

    if (
      biz.type === "pharmacy" &&
      !editForm.owner_is_superintendent &&
      !looksLikeEmail(trimmedSuperintendentEmail)
    ) {
      toast.error("Enter a valid superintendent pharmacist email address");
      return;
    }

    let normalizedBusinessPhone: string | null = null;
    let normalizedOwnerPhone = "";
    let normalizedSuperintendentPhone: string | null = null;

    try {
      normalizedOwnerPhone = normalizeGhanaPhone(editForm.owner_phone);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Enter a valid owner phone number");
      return;
    }

    if (editForm.phone.trim()) {
      try {
        normalizedBusinessPhone = normalizeGhanaPhone(editForm.phone);
      } catch {
        toast.error("Enter a valid public business phone number");
        return;
      }
    }

    if (biz.type === "pharmacy") {
      if (editForm.owner_is_superintendent) {
        normalizedSuperintendentPhone = normalizedOwnerPhone;
      } else {
        try {
          normalizedSuperintendentPhone = normalizeGhanaPhone(editForm.superintendent_phone);
        } catch {
          toast.error("Enter a valid superintendent pharmacist phone number");
          return;
        }
      }
    }

    setBusy(true);

    const superintendentFullName =
      biz.type !== "pharmacy"
        ? null
        : editForm.owner_is_superintendent
          ? trimmedOwnerFullName
          : trimmedSuperintendentName;
    const superintendentEmail =
      biz.type !== "pharmacy"
        ? null
        : editForm.owner_is_superintendent
          ? trimmedOwnerEmail
          : trimmedSuperintendentEmail;

    const { data: updatedPrivateContacts, error } = await supabase.rpc(
      "update_business_profile_with_contacts",
      {
        _business_id: biz.id,
        _name: trimmedBusinessName,
        _license_number: editForm.license_number.trim() || null,
        _owner_is_superintendent: biz.type === "pharmacy" ? editForm.owner_is_superintendent : true,
        _superintendent_name: superintendentFullName,
        _city: editForm.city.trim() || null,
        _region: editForm.region.trim() || null,
        _phone: normalizedBusinessPhone,
        _address: editForm.address.trim() || null,
        _public_email: trimmedPublicEmail || null,
        _working_hours: editForm.working_hours.trim() || null,
        _location_description: editForm.location_description.trim() || null,
        _owner_full_name: trimmedOwnerFullName,
        _owner_phone: normalizedOwnerPhone,
        _owner_email: trimmedOwnerEmail,
        _superintendent_phone: normalizedSuperintendentPhone,
        _superintendent_email: superintendentEmail,
      },
    );

    setBusy(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    setPrivateContact(((updatedPrivateContacts ?? [])[0] as PrivateContact | undefined) ?? null);
    toast.success("Business details updated");
    setShowEditDialog(false);
    void reload();
  };

  const TypeIcon =
    biz.type === "wholesaler" ? Building2 : isHospitalOrClinic(biz) ? Hospital : Store;
  const ownerContact = {
    fullName: privateContact?.owner_full_name ?? "-",
    phone: privateContact?.owner_phone ? formatGhanaPhone(privateContact.owner_phone) : "-",
    email: privateContact?.owner_email ?? "-",
  };
  const superintendentContact =
    biz.type !== "pharmacy"
      ? null
      : biz.owner_is_superintendent
        ? ownerContact
        : {
            fullName:
              firstNonEmpty(privateContact?.superintendent_full_name, biz.superintendent_name) ??
              "-",
            phone: privateContact?.superintendent_phone
              ? formatGhanaPhone(privateContact.superintendent_phone)
              : "-",
            email: privateContact?.superintendent_email ?? "-",
          };
  const summaryLocation = [biz.city, biz.region].filter(Boolean).join(", ") || "-";
  const summaryLicense = biz.license_number ?? "-";
  const summaryPhone = biz.phone ? formatGhanaPhone(biz.phone) : "-";
  const summaryEmail = biz.public_email ?? "-";
  const currentSuperintendentName = editForm.owner_is_superintendent
    ? editForm.owner_full_name
    : editForm.superintendent_name;
  const currentSuperintendentPhone = editForm.owner_is_superintendent
    ? editForm.owner_phone
    : editForm.superintendent_phone;
  const currentSuperintendentEmail = editForm.owner_is_superintendent
    ? editForm.owner_email
    : editForm.superintendent_email;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted">
            <TypeIcon className="h-5 w-5 text-primary" />
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-lg font-bold">{biz.name}</h3>
              <Badge variant="secondary" className="text-[10px] uppercase">
                {businessKindLabel(biz)}
              </Badge>
            </div>

            <div className="text-sm text-muted-foreground">
              {summaryLocation} | License {summaryLicense} | {summaryPhone}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">Public email: {summaryEmail}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              Owner: {ownerContact.fullName} | {ownerContact.phone}
            </div>
            {biz.type === "pharmacy" && !isOtcSeller(biz) && superintendentContact && (
              <div className="mt-1 text-xs text-muted-foreground">
                Superintendent: {superintendentContact.fullName}
                {biz.owner_is_superintendent ? " (same as owner)" : ""}
              </div>
            )}
            <div className="mt-1 text-xs text-muted-foreground">
              Submitted {timeAgo(biz.created_at)}
            </div>
            {biz.verification_status === "rejected" && biz.rejection_reason && (
              <div className="mt-2 text-xs text-destructive">Reason: {biz.rejection_reason}</div>
            )}
          </div>
        </div>

        {isOtcSeller(biz) && (
          <div className="order-last w-full">
            <OtcLicencePanel businessId={biz.id} licenceNumber={biz.license_number} />
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={() => setShowViewDialog(true)}>
            <Eye className="h-4 w-4" /> View
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditForm(buildEditForm(biz, privateContact));
              setShowEditDialog(true);
            }}
          >
            <Edit className="h-4 w-4" /> Edit
          </Button>

          <FacilityKindButton
            businessId={biz.id}
            businessName={biz.name}
            currentType={biz.type}
            facilityKind={biz.facility_kind}
            onChanged={reload}
          />

          <ChangeBusinessTypeDialog
            businessId={biz.id}
            businessName={biz.name}
            currentType={biz.type}
            verificationStatus={biz.verification_status}
            onChanged={reload}
          />

          {biz.verification_status === "pending" && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowRejectDialog(true)}
                disabled={busy}
              >
                <ShieldX className="h-4 w-4" /> Reject
              </Button>
              <Button variant="hero" size="sm" onClick={approve} disabled={busy || !docsReady}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}{" "}
                Approve
              </Button>
            </>
          )}

          {biz.type === "pharmacy" && biz.verification_status === "approved" && (
            <CreditRequestEligibility pharmacyId={biz.id} />
          )}
          {biz.verification_status === "approved" && (
            <Button variant="outline" size="sm" onClick={() => setShowRejectDialog(true)}>
              Revoke
            </Button>
          )}

          {biz.verification_status === "rejected" && (
            <Button variant="hero" size="sm" onClick={approve} disabled={busy || !docsReady}>
              Re-approve
            </Button>
          )}
        </div>
      </div>

      <div className="mt-4 border-t border-border pt-4">
        <div className="mb-2 text-xs uppercase tracking-wider text-muted-foreground">Documents</div>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setDocsReady(false);
            setDocsRevision((value) => value + 1);
          }}
        >
          Reload documents
        </Button>
        {docsError ? (
          <p role="alert">Could not load documents. Reload before reviewing.</p>
        ) : !docsReady ? (
          <p role="status">Loading documents...</p>
        ) : docs.length === 0 ? (
          <div className="text-sm italic text-muted-foreground">No documents uploaded yet.</div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {docs.map((doc) => (
              <Button
                key={doc.id}
                variant="outline"
                size="sm"
                onClick={() => openDoc(doc.storage_path)}
              >
                <FileText className="h-4 w-4" /> {doc.doc_type}
              </Button>
            ))}
          </div>
        )}
      </div>

      <Dialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {biz.name}</DialogTitle>
            <DialogDescription>
              Tell the business why it was rejected so they can correct and resubmit.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor={`reject-reason-${biz.id}`}>Reason</Label>
            <Input
              id={`reject-reason-${biz.id}`}
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="Documents are not legible..."
            />
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRejectDialog(false)}>
              Cancel
            </Button>
            <Button variant="hero" onClick={reject} disabled={busy || !docsReady}>
              Confirm reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showViewDialog} onOpenChange={setShowViewDialog}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Business Details</DialogTitle>
            <DialogDescription>
              Registration details, private contacts and uploaded documents for this business.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[75vh] space-y-6 overflow-y-auto pr-1">
            <section className="space-y-4">
              <div>
                <h4 className="font-semibold">Public business profile</h4>
                <p className="text-sm text-muted-foreground">
                  These are the business details that can safely surface externally.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <DetailField label="Business name" value={biz.name} />
                <div>
                  <div className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Status
                  </div>
                  <Badge
                    variant={
                      biz.verification_status === "approved"
                        ? "default"
                        : biz.verification_status === "rejected"
                          ? "destructive"
                          : "secondary"
                    }
                  >
                    {biz.verification_status}
                  </Badge>
                </div>
                <DetailField label="Business type" value={businessKindLabel(biz)} />
                <DetailField label="License number" value={biz.license_number ?? "-"} />
                <DetailField label="Public phone" value={summaryPhone} />
                <DetailField label="Public email" value={summaryEmail} />
                <DetailField label="City" value={biz.city ?? "-"} />
                <DetailField label="Region" value={biz.region ?? "-"} />
                <DetailField label="GPS address" value={biz.address ?? "-"} />
                <DetailField label="Working hours" value={biz.working_hours ?? "-"} />
                <DetailField label="Submitted" value={timeAgo(biz.created_at)} />
              </div>

              <div>
                <div className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Exact location description
                </div>
                <div className="whitespace-pre-line rounded-lg border border-border bg-muted/20 p-3 text-sm">
                  {biz.location_description ?? "-"}
                </div>
              </div>
            </section>

            <section className="space-y-4">
              <div>
                <h4 className="font-semibold">Owner details</h4>
                <p className="text-sm text-muted-foreground">
                  Private contact details for verification and support.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <DetailField label="Owner full name" value={ownerContact.fullName} />
                <DetailField label="Owner phone" value={ownerContact.phone} />
                <DetailField label="Owner email" value={ownerContact.email} />
              </div>
            </section>

            {biz.type === "pharmacy" && !isOtcSeller(biz) && superintendentContact && (
              <section className="space-y-4">
                <div>
                  <h4 className="font-semibold">Superintendent pharmacist</h4>
                  <p className="text-sm text-muted-foreground">
                    Stored privately for compliance and admin review.
                  </p>
                </div>

                <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm text-muted-foreground">
                  {biz.owner_is_superintendent
                    ? "The owner is also marked as the superintendent pharmacist."
                    : "A separate superintendent pharmacist is recorded for this pharmacy."}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <DetailField label="Full name" value={superintendentContact.fullName} />
                  <DetailField label="Phone" value={superintendentContact.phone} />
                  <DetailField label="Email" value={superintendentContact.email} />
                </div>
              </section>
            )}

            {biz.rejection_reason && (
              <section>
                <div className="mb-1 text-xs font-medium uppercase tracking-wider text-destructive">
                  Rejection reason
                </div>
                <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
                  {biz.rejection_reason}
                </div>
              </section>
            )}

            <section>
              <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Documents
              </div>
              {docsError ? (
                <p role="alert">Could not load documents. Reload before reviewing.</p>
              ) : !docsReady ? (
                <p role="status">Loading documents...</p>
              ) : docs.length === 0 ? (
                <div className="text-sm italic text-muted-foreground">No documents uploaded.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {docs.map((doc) => (
                    <Button
                      key={doc.id}
                      variant="outline"
                      size="sm"
                      onClick={() => openDoc(doc.storage_path)}
                    >
                      <FileText className="h-4 w-4" /> {doc.doc_type}
                    </Button>
                  ))}
                </div>
              )}
            </section>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowViewDialog(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Edit Business Details</DialogTitle>
            <DialogDescription>
              Update this business's public profile and private verification contacts.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[75vh] space-y-6 overflow-y-auto pr-1">
            <section className="space-y-4">
              <div>
                <h4 className="font-semibold">Public business profile</h4>
                <p className="text-sm text-muted-foreground">
                  These details are safe to expose to buyers and marketplace listings.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor={`edit-name-${biz.id}`}>Business Name *</Label>
                  <Input
                    id={`edit-name-${biz.id}`}
                    value={editForm.name}
                    onChange={(event) =>
                      setEditForm((current) => ({ ...current, name: event.target.value }))
                    }
                    placeholder="Business name"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-license-${biz.id}`}>License Number</Label>
                  <Input
                    id={`edit-license-${biz.id}`}
                    value={editForm.license_number}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        license_number: event.target.value,
                      }))
                    }
                    placeholder="PHA-2024-001"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-public-phone-${biz.id}`}>Public Phone</Label>
                  <Input
                    id={`edit-public-phone-${biz.id}`}
                    value={editForm.phone}
                    onChange={(event) =>
                      setEditForm((current) => ({ ...current, phone: event.target.value }))
                    }
                    placeholder="+233 24 000 0000"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-public-email-${biz.id}`}>Public Email</Label>
                  <Input
                    id={`edit-public-email-${biz.id}`}
                    type="email"
                    value={editForm.public_email}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        public_email: event.target.value,
                      }))
                    }
                    placeholder="hello@business.com"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-working-hours-${biz.id}`}>Working Hours</Label>
                  <Input
                    id={`edit-working-hours-${biz.id}`}
                    value={editForm.working_hours}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        working_hours: event.target.value,
                      }))
                    }
                    placeholder="Mon-Sat 8am-9pm"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-city-${biz.id}`}>City</Label>
                  <Input
                    id={`edit-city-${biz.id}`}
                    value={editForm.city}
                    onChange={(event) =>
                      setEditForm((current) => ({ ...current, city: event.target.value }))
                    }
                    placeholder="Accra"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-region-${biz.id}`}>Region</Label>
                  <Input
                    id={`edit-region-${biz.id}`}
                    value={editForm.region}
                    onChange={(event) =>
                      setEditForm((current) => ({ ...current, region: event.target.value }))
                    }
                    placeholder="Greater Accra"
                  />
                </div>

                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor={`edit-address-${biz.id}`}>GPS Address</Label>
                  <Input
                    id={`edit-address-${biz.id}`}
                    value={editForm.address}
                    onChange={(event) =>
                      setEditForm((current) => ({ ...current, address: event.target.value }))
                    }
                    placeholder="GA-123-4567"
                  />
                </div>

                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor={`edit-location-description-${biz.id}`}>
                    Exact Location Description
                  </Label>
                  <Textarea
                    id={`edit-location-description-${biz.id}`}
                    value={editForm.location_description}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        location_description: event.target.value,
                      }))
                    }
                    placeholder="Near the clinic, opposite the station."
                    rows={4}
                  />
                </div>
              </div>
            </section>

            <section className="space-y-4">
              <div>
                <h4 className="font-semibold">Owner details</h4>
                <p className="text-sm text-muted-foreground">
                  Private fields used for onboarding, verification, and follow-up.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor={`edit-owner-full-name-${biz.id}`}>Owner Full Name *</Label>
                  <Input
                    id={`edit-owner-full-name-${biz.id}`}
                    value={editForm.owner_full_name}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        owner_full_name: event.target.value,
                      }))
                    }
                    placeholder="Owner's full name"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-owner-phone-${biz.id}`}>Owner Phone Number *</Label>
                  <Input
                    id={`edit-owner-phone-${biz.id}`}
                    value={editForm.owner_phone}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        owner_phone: event.target.value,
                      }))
                    }
                    placeholder="+233 24 000 0000"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`edit-owner-email-${biz.id}`}>Owner Email Address *</Label>
                  <Input
                    id={`edit-owner-email-${biz.id}`}
                    type="email"
                    value={editForm.owner_email}
                    onChange={(event) =>
                      setEditForm((current) => ({
                        ...current,
                        owner_email: event.target.value,
                      }))
                    }
                    placeholder="owner@business.com"
                  />
                </div>
              </div>
            </section>

            {biz.type === "pharmacy" && (
              <section className="space-y-4">
                <div>
                  <h4 className="font-semibold">Superintendent pharmacist</h4>
                  <p className="text-sm text-muted-foreground">
                    Required for pharmacies and kept private from the marketplace.
                  </p>
                </div>

                <div className="rounded-xl border border-border bg-muted/30 p-4">
                  <div className="flex items-start gap-3">
                    <Checkbox
                      id={`edit-owner-is-superintendent-${biz.id}`}
                      checked={editForm.owner_is_superintendent}
                      onCheckedChange={(checked) =>
                        setEditForm((current) => ({
                          ...current,
                          owner_is_superintendent: checked === true,
                        }))
                      }
                    />
                    <div className="space-y-1">
                      <Label
                        htmlFor={`edit-owner-is-superintendent-${biz.id}`}
                        className="cursor-pointer text-sm font-medium"
                      >
                        Owner is also the Superintendent Pharmacist
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        When enabled, the superintendent contact mirrors the owner details.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor={`edit-superintendent-name-${biz.id}`}>
                      Superintendent Full Name
                    </Label>
                    <Input
                      id={`edit-superintendent-name-${biz.id}`}
                      value={currentSuperintendentName}
                      onChange={(event) =>
                        setEditForm((current) => ({
                          ...current,
                          superintendent_name: event.target.value,
                        }))
                      }
                      placeholder="Superintendent pharmacist full name"
                      disabled={editForm.owner_is_superintendent}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`edit-superintendent-phone-${biz.id}`}>
                      Superintendent Phone Number
                    </Label>
                    <Input
                      id={`edit-superintendent-phone-${biz.id}`}
                      value={currentSuperintendentPhone}
                      onChange={(event) =>
                        setEditForm((current) => ({
                          ...current,
                          superintendent_phone: event.target.value,
                        }))
                      }
                      placeholder="+233 24 000 0000"
                      disabled={editForm.owner_is_superintendent}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`edit-superintendent-email-${biz.id}`}>
                      Superintendent Email Address
                    </Label>
                    <Input
                      id={`edit-superintendent-email-${biz.id}`}
                      type="email"
                      value={currentSuperintendentEmail}
                      onChange={(event) =>
                        setEditForm((current) => ({
                          ...current,
                          superintendent_email: event.target.value,
                        }))
                      }
                      placeholder="superintendent@business.com"
                      disabled={editForm.owner_is_superintendent}
                    />
                  </div>
                </div>
              </section>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEditDialog(false)}>
              Cancel
            </Button>
            <Button variant="hero" onClick={saveEdit} disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

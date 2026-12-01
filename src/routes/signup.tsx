import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Building2, CheckCircle, Hospital, Pill, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { PasswordStrength } from "@/components/auth/PasswordStrength";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import logo from "@/assets/logo.jpg";
import { supabase } from "@/integrations/supabase/client";
import { GH_REGIONS } from "@/lib/format";
import { formatGhanaPhone } from "@/lib/ghana-phone";
import { getSignupSchema, type SignupForm } from "@/lib/signup-validation";
import { buildSignupPayload } from "@/lib/signup-payload";
import { useOtcSignupAvailable } from "@/lib/otc";
import { getAppUrl } from "@/lib/site-url";
import { consentMetadata } from "@/lib/privacy";

export const Route = createFileRoute("/signup")({
  head: () => ({
    meta: [
      { title: "Create account - Drugxone" },
      { name: "description", content: "Join Ghana's B2B pharmaceutical marketplace." },
    ],
  }),
  component: SignupPage,
});

type TextField = keyof SignupForm;

function SignupPage() {
  const navigate = useNavigate();
  // A hospital or clinic buys like a pharmacy, so it signs up with the pharmacy role.
  const [kind, setKind] = useState<
    "pharmacy" | "hospital_clinic" | "otc_medicine_seller" | "wholesaler"
  >("pharmacy");
  const role = kind === "wholesaler" ? "wholesaler" : "pharmacy";
  const isFacility = kind === "hospital_clinic";
  const isOtc = kind === "otc_medicine_seller";
  const otcAvailable = useOtcSignupAvailable();
  const buyerName = isOtc ? "OTC medicine shop" : isFacility ? "Hospital / clinic" : "Pharmacy";
  const [form, setForm] = useState<SignupForm>({
    ownerFullName: "",
    ownerPhone: "",
    businessName: "",
    licenseNumber: "",
    businessPhone: "",
    businessEmail: "",
    city: "",
    region: "Greater Accra",
    gpsAddress: "",
    locationDescription: "",
    workingHours: "",
    ownerEmail: "",
    password: "",
    ownerIsSuperintendent: true,
    superintendentName: "",
    superintendentPhone: "",
    superintendentEmail: "",
  });
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [agreed, setAgreed] = useState(false);

  const update = (field: TextField, value: SignupForm[TextField]) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const formatPhoneField = (field: "ownerPhone" | "businessPhone" | "superintendentPhone") => {
    setForm((current) => {
      const value = current[field].trim();
      if (!value) {
        return current;
      }

      try {
        return { ...current, [field]: formatGhanaPhone(value) };
      } catch {
        return current;
      }
    });
  };

  const superintendentDetails = {
    name: form.ownerIsSuperintendent ? form.ownerFullName : form.superintendentName,
    phone: form.ownerIsSuperintendent ? form.ownerPhone : form.superintendentPhone,
    email: form.ownerIsSuperintendent ? form.ownerEmail : form.superintendentEmail,
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (loading) return;
    if (form.password !== confirmPassword) {
      toast.error("Passwords do not match. Re-enter your confirmation password.");
      document.getElementById("confirmPassword")?.focus();
      return;
    }
    if (!agreed) {
      toast.error("Please accept the Terms of Use and Privacy Notice to continue.");
      document.getElementById("agree")?.focus();
      return;
    }

    // An OTC medicine seller has no superintendent pharmacist, so those fields are hidden.
    const parsed = getSignupSchema(role).safeParse(
      isOtc ? { ...form, ownerIsSuperintendent: true } : form,
    );
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = String(issue?.path[0] ?? "");
      const input = document.getElementById(field === "licenseNumber" ? "license" : field);
      const label = document.querySelector(`label[for="${input?.id}"]`)?.textContent;
      toast.error(label ? `${label}: ${issue?.message}` : (issue?.message ?? "Check the form"));
      input?.focus();
      return;
    }

    setLoading(true);

    try {
      const redirectUrl = getAppUrl("/dashboard");
      const signupPayload = buildSignupPayload(
        parsed.data,
        role,
        kind === "hospital_clinic" || kind === "otc_medicine_seller" ? kind : null,
      );

      const { data, error } = await supabase.auth.signUp({
        email: signupPayload.email,
        password: form.password,
        options: {
          emailRedirectTo: redirectUrl,
          data: { ...signupPayload.metadata, ...consentMetadata() },
        },
      });

      if (error) {
        const rateLimited =
          error.status === 429 || /rate limit|too many/i.test(error.message ?? "");
        toast.error(
          rateLimited
            ? "Too many signup attempts right now. Please wait a few minutes and try again."
            : error.message,
        );
        return;
      }

      if (!data.user) {
        toast.error("Signup failed");
        return;
      }

      // The business row is created by the auth trigger so both auto-confirmed
      // and email-confirmed signups land in the same workspace shape.
      // If session exists Supabase skipped email confirmation - go straight to dashboard
      if (data.session) {
        toast.success(
          "Account created! Complete your business verification to start using the DrugXOne marketplace.",
        );
        navigate({ to: "/dashboard" });
      } else {
        // Email confirmation is enabled - prompt the user to check inbox
        setEmailSent(true);
      }
    } catch {
      toast.error("Unable to complete signup. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-soft flex items-center justify-center p-4 py-10">
      <div className="w-full max-w-3xl">
        <Link to="/" className="flex items-center justify-center gap-2 mb-8">
          <img src={logo} alt="Drugxone" className="h-10 w-10 rounded-xl object-contain" />
          <span className="font-display text-xl font-bold">
            Drug<span className="text-primary">xone</span>
          </span>
        </Link>

        {emailSent ? (
          <Card className="p-8 shadow-elegant text-center space-y-4">
            <CheckCircle className="mx-auto h-12 w-12 text-green-500" />
            <h1 className="font-display text-2xl font-bold">Confirm your email</h1>
            <p className="text-sm text-muted-foreground">
              We sent a confirmation link to <strong>{form.ownerEmail}</strong>. Click it to
              activate your account, then sign in and complete your business verification.
            </p>
            <Link to="/login" className="text-sm text-primary hover:underline font-medium block">
              Go to sign in
            </Link>
          </Card>
        ) : (
          <Card className="p-8 shadow-elegant">
            <h1 className="font-display text-2xl font-bold">Create your account</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              We verify every business before they can transact. Business-facing details stay
              public, while owner and superintendent contacts stay internal.
            </p>

            <div
              className={`mt-6 grid grid-cols-1 gap-2 rounded-xl bg-muted p-1 ${
                otcAvailable ? "sm:grid-cols-2 md:grid-cols-4" : "sm:grid-cols-3"
              }`}
            >
              {(
                [
                  { value: "pharmacy", label: "Pharmacy", icon: Store },
                  { value: "hospital_clinic", label: "Hospital / clinic", icon: Hospital },
                  { value: "otc_medicine_seller", label: "OTC medicine seller", icon: Pill },
                  { value: "wholesaler", label: "Wholesaler", icon: Building2 },
                ] as const
              )
                .filter((option) => otcAvailable || option.value !== "otc_medicine_seller")
                .map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setKind(option.value)}
                    aria-pressed={kind === option.value}
                    className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-all ${
                      kind === option.value
                        ? "bg-surface text-foreground shadow-soft"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <option.icon className="h-4 w-4" /> {option.label}
                  </button>
                ))}
            </div>
            {isOtc && (
              <p className="mt-2 text-sm text-muted-foreground">
                OTC medicine sellers can order only medicines approved for them, after a platform
                admin has verified the licence.
              </p>
            )}

            <form className="mt-6 space-y-6" onSubmit={onSubmit}>
              <section className="space-y-4 rounded-2xl border border-border/70 bg-muted/20 p-5">
                <div>
                  <h2 className="font-display text-lg font-semibold">
                    {role === "pharmacy" ? `${buyerName} Information` : "Business Information"}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    These are the details we use to present and verify your workspace.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="businessName">
                      {role === "pharmacy" ? `${buyerName} name` : "Wholesale company name"}
                    </Label>
                    <Input
                      id="businessName"
                      value={form.businessName}
                      onChange={(e) => update("businessName", e.target.value)}
                      placeholder={
                        role === "pharmacy"
                          ? isFacility
                            ? "e.g. Ridge Community Clinic"
                            : "e.g. Goodlife Pharmacy"
                          : "e.g. Drugxone Wholesale"
                      }
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="businessPhone">
                      {role === "pharmacy"
                        ? `${buyerName} phone (public)`
                        : "Business phone (public)"}
                    </Label>
                    <Input
                      id="businessPhone"
                      type="tel"
                      value={form.businessPhone}
                      onChange={(e) => update("businessPhone", e.target.value)}
                      onBlur={() => formatPhoneField("businessPhone")}
                      placeholder="+233 24 000 0000 or 024 000 0000"
                      required
                      autoComplete="tel"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="businessEmail">
                      {role === "pharmacy"
                        ? `${buyerName} email (public)`
                        : "Business email (public)"}
                    </Label>
                    <Input
                      id="businessEmail"
                      type="email"
                      value={form.businessEmail}
                      onChange={(e) => update("businessEmail", e.target.value)}
                      placeholder="hello@business.gh"
                      required
                      autoComplete="email"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="license">
                      {role === "pharmacy"
                        ? isFacility
                          ? "Pharmacy Council license # (of the pharmacy or dispensary)"
                          : isOtc
                            ? "Pharmacy Council OTC medicine seller license #"
                            : "Pharmacy Council license #"
                        : "Pharmacy Council license / business registration #"}
                    </Label>
                    <Input
                      id="license"
                      value={form.licenseNumber}
                      onChange={(e) => update("licenseNumber", e.target.value)}
                      placeholder="e.g. PC/CS/GR/000A"
                      required
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="city">City</Label>
                    <Input
                      id="city"
                      value={form.city}
                      onChange={(e) => update("city", e.target.value)}
                      placeholder="Accra"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="region">Region</Label>
                    <Select value={form.region} onValueChange={(value) => update("region", value)}>
                      <SelectTrigger id="region">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {GH_REGIONS.map((region) => (
                          <SelectItem key={region} value={region}>
                            {region}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="gpsAddress">GPS address</Label>
                    <Input
                      id="gpsAddress"
                      value={form.gpsAddress}
                      onChange={(e) => update("gpsAddress", e.target.value)}
                      placeholder="GA-123-4567"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="workingHours">Working hours</Label>
                    <Input
                      id="workingHours"
                      value={form.workingHours}
                      onChange={(e) => update("workingHours", e.target.value)}
                      placeholder="Mon-Sat 8am-9pm"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="locationDescription">Exact location description</Label>
                  <Textarea
                    id="locationDescription"
                    value={form.locationDescription}
                    onChange={(e) => update("locationDescription", e.target.value)}
                    placeholder="Add a landmark, building name, or floor so deliveries arrive quickly."
                    className="min-h-[110px]"
                  />
                </div>
              </section>

              {role === "pharmacy" && !isOtc && (
                <section className="space-y-4 rounded-2xl border border-border/70 bg-muted/20 p-5">
                  <div>
                    <h2 className="font-display text-lg font-semibold">
                      Superintendent Pharmacist
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      These details remain internal for review and compliance checks.
                    </p>
                  </div>

                  <div className="flex items-start gap-3 rounded-xl border border-border bg-background/80 p-4">
                    <Checkbox
                      id="owner-is-superintendent"
                      checked={form.ownerIsSuperintendent}
                      onCheckedChange={(checked) =>
                        setForm((current) => ({
                          ...current,
                          ownerIsSuperintendent: checked === true,
                        }))
                      }
                    />
                    <div className="space-y-1">
                      <Label
                        htmlFor="owner-is-superintendent"
                        className="cursor-pointer text-sm font-medium"
                      >
                        Owner is also the Superintendent Pharmacist
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        When this is on, we auto-fill the superintendent details from the owner
                        section below.
                      </p>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="superintendentName">Full name</Label>
                      <Input
                        id="superintendentName"
                        value={superintendentDetails.name}
                        onChange={(e) => update("superintendentName", e.target.value)}
                        placeholder="Enter the superintendent pharmacist's name"
                        disabled={form.ownerIsSuperintendent}
                        required={!form.ownerIsSuperintendent}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="superintendentPhone">Phone number</Label>
                      <Input
                        id="superintendentPhone"
                        type="tel"
                        value={superintendentDetails.phone}
                        onChange={(e) => update("superintendentPhone", e.target.value)}
                        onBlur={() =>
                          !form.ownerIsSuperintendent && formatPhoneField("superintendentPhone")
                        }
                        placeholder="+233 24 000 0000 or 024 000 0000"
                        disabled={form.ownerIsSuperintendent}
                        required={!form.ownerIsSuperintendent}
                        autoComplete="tel"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="superintendentEmail">Email address</Label>
                    <Input
                      id="superintendentEmail"
                      type="email"
                      value={superintendentDetails.email}
                      onChange={(e) => update("superintendentEmail", e.target.value)}
                      placeholder="superintendent@business.gh"
                      disabled={form.ownerIsSuperintendent}
                      required={!form.ownerIsSuperintendent}
                      autoComplete="email"
                    />
                  </div>
                </section>
              )}

              <section className="space-y-4 rounded-2xl border border-border/70 bg-muted/20 p-5">
                <div>
                  <h2 className="font-display text-lg font-semibold">
                    {role === "wholesaler" ? "Owner/Admin Details" : "Owner Details"}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    This is the account that signs in and manages the workspace.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="ownerFullName">Owner's full name</Label>
                    <Input
                      id="ownerFullName"
                      value={form.ownerFullName}
                      onChange={(e) => update("ownerFullName", e.target.value)}
                      placeholder="Enter owner's full name"
                      required
                      autoComplete="name"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="ownerPhone">Owner phone number</Label>
                    <Input
                      id="ownerPhone"
                      type="tel"
                      value={form.ownerPhone}
                      onChange={(e) => update("ownerPhone", e.target.value)}
                      onBlur={() => formatPhoneField("ownerPhone")}
                      placeholder="+233 24 000 0000 or 024 000 0000"
                      required
                      autoComplete="tel"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="ownerEmail">Owner email address (used to sign in)</Label>
                    <Input
                      id="ownerEmail"
                      type="email"
                      value={form.ownerEmail}
                      onChange={(e) => update("ownerEmail", e.target.value)}
                      placeholder="owner@business.gh"
                      required
                      autoComplete="email"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="password">Password</Label>
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      value={form.password}
                      onChange={(e) => update("password", e.target.value)}
                      placeholder="At least 10 characters"
                      required
                      autoComplete="new-password"
                    />
                    <PasswordStrength
                      password={form.password}
                      context={{ email: form.ownerEmail, name: form.ownerFullName }}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirmPassword">Confirm password</Label>
                  <Input
                    id="confirmPassword"
                    type={showPassword ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    autoComplete="new-password"
                    placeholder="Re-enter your password"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? "Hide passwords" : "Show passwords"}
                  </Button>
                </div>
              </section>

              <div className="flex items-start gap-2">
                <Checkbox
                  id="agree"
                  checked={agreed}
                  onCheckedChange={(value) => setAgreed(value === true)}
                  className="mt-0.5"
                />
                <Label htmlFor="agree" className="text-sm font-normal leading-snug">
                  I have read and agree to the{" "}
                  <Link to="/terms" target="_blank" className="font-medium text-primary underline">
                    Terms of Use
                  </Link>{" "}
                  and the{" "}
                  <Link
                    to="/privacy"
                    target="_blank"
                    className="font-medium text-primary underline"
                  >
                    Privacy Notice
                  </Link>
                  .
                </Label>
              </div>

              <Button type="submit" variant="hero" size="lg" className="w-full" disabled={loading}>
                {loading ? "Creating account..." : "Create account"}
              </Button>
            </form>

            <p className="mt-6 text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <Link to="/login" className="font-medium text-primary hover:underline">
                Sign in
              </Link>
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}

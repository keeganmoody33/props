"use client";

import { ProfileLinksFields } from "./profile-links-fields";
import { cardStatusLabel, statusFallbackLabel } from "@/src/domain/relationship-level";
import { convexAuthToken } from "@/src/domain/convex-auth-token";
import { classifyEvidenceUpload, EVIDENCE_UPLOAD_ACCEPT } from "@/src/domain/evidence-upload";
import {
  Show,
  UserButton,
  useUser,
  useAuth,
  useClerk,
} from "@clerk/nextjs";
import { useAction, useConvex, useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PublicProfile } from "@/src/domain/public-profile";
import { defaultReview, explicitPublicationCards, githubRefreshConnector, isCurrentReview, reviewActivity, reviewUsageLink, setReviewCostVisibility, type ReviewEdit } from "@/src/domain/review";
import { buildExport, collectPages, downloadJson, exportFilename } from "@/src/client/export-data";
import { USAGE_LINK_LABELS, usageLinkLabelText } from "@/src/domain/usage-links";
import { isRelationshipConfirmed } from "@/src/domain/inventory";
import { privateCardPrimaryLink, offeredPrivatePublicationLink } from "@/src/domain/product-destination";
import { listedCredit } from "@/src/domain/props-credit";
import { costSchema, type CostVisibility } from "@/src/domain/cost";
import { ProductKnowledgePanel } from "./product-knowledge-panel";
import { PrivateEvidencePanel } from "./private-evidence-panel";
import { AccountEvidence } from "./account-evidence";
import { ProductCard } from "./product-card";
import { ProductBrandControls } from "./product-brand-controls";
import { OwnerCollection } from "./owner-collection";
import { openRelationship } from "@/src/client/relationship-location";
import { MailboxManagement } from "./mailbox-management";
import { prepareCollectionBrands, type BrandPreparationItem } from "@/src/client/product-brand-preparation";
import { CopyProfileLink } from "./copy-profile-link";
import { SharingPreview } from "./sharing-preview";
import { SearchListingChoice } from "./search-listing-choice";
import { previewedUser } from "@/src/domain/search-listing";
import { StackPicker } from "./stack-builder";
import { ShareAllSection } from "./share-all-step";
import { CollectionWalkthrough, type LinesRequest } from "./walkthrough";
import { MeasurementSharingChoices } from "./measurement-review";
import { FirstResultPanel, useFirstResultSource } from "./first-result";
import { SignedOutCollection } from "./signed-out-collection";
import { selectFirstResultSource } from "@/src/client/first-result-intent";
import { errorMessage } from "@/src/domain/user-error";

type ManualProductInput = { name: string; website?: string; description?: string; status?: "ACTIVE" | "TESTING" | "ARCHIVED"; operationId: string };

function CollectionBrandPreparation({ propIds }: { propIds: Id<"props">[] }) {
  const convex = useConvex();
  const [attempt, setAttempt] = useState(0);
  const attemptedRetry = useRef(0);
  const [progress, setProgress] = useState<{ items: BrandPreparationItem[]; done: boolean }>({ items: [], done: false });
  const selection = JSON.stringify([...new Set(propIds)].sort());
  useEffect(() => {
    const controller = new AbortController();
    const retryFailed = attempt > attemptedRetry.current;
    attemptedRetry.current = attempt;
    void prepareCollectionBrands({
      propIds: JSON.parse(selection), signal: controller.signal,
      prepare: ids => convex.mutation(api.productBrands.prepareForProps, { propIds: ids as Id<"props">[], retryFailed }),
      read: ids => convex.query(api.productBrands.getPreparationForProps, { propIds: ids as Id<"props">[] }),
      report: (items, done) => setProgress({ items, done }),
    });
    return () => controller.abort();
  }, [convex, selection, attempt]);
  if (!propIds.length) return null;
  const ready = progress.items.filter(item => item.status === "READY").length;
  const pending = progress.items.filter(item => ["PENDING", "RUNNING", "NOT_REQUESTED"].includes(item.status)).length;
  const failed = progress.items.filter(item => item.status === "FAILED").length;
  const unmatched = progress.items.length - ready - pending - failed;
  return <div className="product-brand-controls" aria-label="Collection appearance">
    <p role="status">Card appearance: {ready} ready, {pending} pending, {failed} unavailable{unmatched ? `, ${unmatched} waiting for a confirmed product match` : ""}.</p>
    {(pending > 0 || failed > 0) && <p>Your products remain available while their appearance is prepared.</p>}
    {progress.done && (failed > 0 || pending > 0) && <><p>Unavailable appearance can be retried after one minute.</p><button type="button" className="secondary-action" onClick={() => setAttempt(value => value + 1)}>Retry unfinished appearance</button></>}
  </div>;
}

export function AddProductForm({ onAdd, onAdded }: { onAdd: (input: ManualProductInput) => Promise<unknown>; onAdded?: (propId: string, status?: ManualProductInput["status"]) => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const retry = useRef<{ body: string; id: string } | null>(null);
  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const choice = String(data.get("relationship") ?? "");
    if (!["ACTIVE", "TESTING", "ARCHIVED", "LATER"].includes(choice)) return;
    const values = {
      name: String(data.get("name") ?? "").trim(),
      website: String(data.get("website") ?? "").trim() || undefined,
      description: String(data.get("description") ?? "").trim() || undefined,
      ...(choice === "LATER" ? {} : { status: choice as ManualProductInput["status"] }),
    };
    const body = JSON.stringify(values);
    if (retry.current?.body !== body) retry.current = { body, id: crypto.randomUUID() };
    setBusy(true);
    setNotice(null);
    try {
      const propId = await onAdd({ ...values, operationId: retry.current.id });
      if (typeof propId === "string") onAdded?.(propId, values.status);
      setNotice({ kind: "saved", text: choice === "LATER"
        ? "Saved privately. Review the card when you're ready to choose how you use this tool. Existing products keep their saved choices and notes."
        : "Saved privately. New tools keep your chosen relationship. Existing products keep their saved choices and notes. Your public page has not changed." });
      retry.current = null;
      form.reset();
    } catch (error) {
      setNotice({ kind: "error", text: errorMessage(error, "The product was not added. Your collection is unchanged; you can retry.") });
    } finally { setBusy(false); }
  }
  return <div id="add-product" className="collection-add">
    <h2>Add a tool</h2>
    <p>Name a tool and choose how you use it. You can keep it as a draft to decide later. Everything is saved privately.</p>
    <form onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }} className="form-grid">
      <label>Product name<input name="name" maxLength={120} required autoComplete="off" disabled={busy} /></label>
      <label>How do you use it?<select name="relationship" aria-label="How do you use it?" defaultValue="" required disabled={busy}>
        <option value="" disabled>Choose a relationship</option>
        {(["ACTIVE", "TESTING", "ARCHIVED"] as const).map(status => <option key={status} value={status}>{statusFallbackLabel(status)}</option>)}
        <option value="LATER">Decide later</option>
      </select></label>
      <details className="full"><summary>Website or a note (optional)</summary><div className="form-grid">
        <label>Website (optional)<input name="website" inputMode="url" placeholder="product.com" autoComplete="url" disabled={busy} /></label>
        <label className="full">What you want to remember (optional)<textarea name="description" rows={2} maxLength={4000} disabled={busy} /></label>
      </div></details>
      <div className="action-row full"><button className="secondary-action" disabled={busy}>{busy ? "Adding…" : "Save tool privately"}</button></div>
    </form>
    <p role="status">{notice?.text}</p>
    {notice?.kind === "saved" && <a href="#private-collection-title">Review your collection</a>}
  </div>;
}

function Builder({ publicOrigin }: { publicOrigin?: string }) {
  const source = useFirstResultSource();
  const convex = useConvex();
  const { user: clerkUser } = useUser();
  const { getToken, sessionClaims } = useAuth();
  const { openUserProfile } = useClerk();
  const ensureAccount = useMutation(api.onboarding.ensureAccount);
  const claimHandle = useMutation(api.onboarding.claimHandle);
  const beginUpload = useMutation(api.onboarding.beginUpload);
  const retainUpload = useMutation(api.onboarding.retainUpload);
  const addManualProduct = useMutation(api.onboarding.addManualProduct);
  const publishSelected = useMutation(api.onboarding.publishSelected);
  const revokeConnector = useMutation(api.connectors.revokeConnector);
  const connectDevin = useAction(api.connectors.connectDevin);
  const shell = useQuery(api.onboarding.getState, { includeCards: false, includeClaims: false, includeLegacyCollections: false, includeAccountEvidence: false });
  const sharing = usePaginatedQuery(api.onboarding.sharingCards, {}, { initialNumItems: 25 });
  const state = useMemo(() => shell && sharing.status !== "LoadingFirstPage" ? { ...shell, cards: sharing.results } : undefined, [shell, sharing.results, sharing.status]);
  const uploadAttempt = useRef<{ file: File; vendor: string; uploadUrl: string } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [listingReady, setListingReady] = useState(false);
  // The share preview hands the cards it kept private for want of a line to the walk, and the walk's last screen asks
  // the share preview to run again, so a person who saved tools without lines isn't left at "Nothing new can be shared".
  const [linesRequest, setLinesRequest] = useState<LinesRequest | null>(null);
  const [sharePreviewRequest, setSharePreviewRequest] = useState(0);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [identityMoreOpen, setIdentityMoreOpen] = useState(false);
  const [measurementSelections, setMeasurementSelections] = useState<Record<string, Id<"rawEvidence">[]>>({});
  const [measurementReviewBasis, setMeasurementReviewBasis] = useState<Record<string, string>>({});
  const [reviewEdits, setReviewEdits] = useState<
    Record<string, ReviewEdit>
  >({});
  const [preview, setPreview] = useState<{
    profile: PublicProfile; revision: number; previewHash: string; selections: FunctionArgs<typeof api.onboarding.publishSelected>["selections"]; basis: string;
    removeAllCards?: boolean; refreshAccounts?: { accountLabel: string }[];
  } | null>(null);
  const previewBasis = useMemo(() => JSON.stringify({ edits: reviewEdits, measurementSelections, measurementReviewBasis, cards: state?.cards, user: previewedUser(state?.user), connectors: state?.connectors }), [reviewEdits, measurementSelections, measurementReviewBasis, state?.cards, state?.user, state?.connectors]);

  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupFailed, setSetupFailed] = useState(false);
  const [setupPending, setSetupPending] = useState(true);
  const clerkId = clerkUser?.id;
  const clerkName = clerkUser?.fullName;
  const clerkAvatar = clerkUser?.imageUrl;

  useEffect(() => {
    if (!clerkId) return;
    let active = true;
    void ensureAccount({
      displayName: clerkName ?? undefined,
      avatarUrl: clerkAvatar,
    }).then(() => {
      if (active) setSetupFailed(false);
    }).catch(() => {
      if (active) setSetupFailed(true);
    }).finally(() => {
      if (active) setSetupPending(false);
    });
    return () => { active = false; };
  }, [clerkId, clerkName, clerkAvatar, ensureAccount, setupAttempt]);

  async function run(label: string, operation: () => Promise<unknown>) {
    setBusy(true);
    setMessage("");
    try {
      await operation();
      setMessage(label);
    } catch (error) {
      setMessage(errorMessage(error, "Something went wrong."));
    } finally {
      setBusy(false);
    }
  }

  async function submitProfile(form: FormData) {
    if (!state || handleState === "unknown") return;
    await run("Identity changes saved to your draft. Review and approve a sharing preview to update your public page.", async () => {
      const urls = form.getAll("profileLinkUrl").map(String);
      const preferred = String(form.get("preferredProfileLink") ?? "");
      await claimHandle({
        handle: handleState === "published" ? state.user.handle : String(form.get("handle")),
        displayName: String(form.get("displayName")),
        bio: String(form.get("bio")),
        profileLinks: form.getAll("profileLinkLabel").map((label, index) => ({ label: String(label), url: urls[index] })),
        preferredLinkUrl: preferred === "" ? null : urls[Number(preferred)],
      });
    });
  }

  async function uploadEvidence(form: FormData) {
    const file = form.get("evidence");
    if (!(file instanceof File) || file.size === 0) {
      setMessage("Choose an export or screenshot first.");
      return;
    }
    await run("Original file retained privately. Review the product in your collection; add selected observations only if the original supports them.", async () => {
      const { sourceType } = classifyEvidenceUpload({ filename: file.name, mimeType: file.type, byteSize: file.size });
      const vendor = String(form.get("vendor"));
      const token = await convexAuthToken({ sessionClaims, getToken });
      if (!token) throw new Error("Sign in again before uploading evidence.");
      if (uploadAttempt.current?.file !== file || uploadAttempt.current.vendor !== vendor) {
        const { uploadUrl } = await beginUpload({ filename: file.name, mimeType: file.type || "application/octet-stream", byteSize: file.size, vendor });
        uploadAttempt.current = { file, vendor, uploadUrl };
      }
      const response = await fetch(uploadAttempt.current.uploadUrl, {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": file.type || "application/octet-stream", Authorization: `Bearer ${token}` },
        body: file,
      });
      if (!response.ok) {
        if (response.status === 404 || response.status === 409) uploadAttempt.current = null;
        throw new Error("Evidence upload failed. Retry the file; expired uploads start again.");
      }
      const { storageId } = (await response.json()) as {
        storageId: Id<"_storage">;
      };
      await retainUpload({
        storageId,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        byteSize: file.size,
        sourceType,
        vendor,
      });
      uploadAttempt.current = null;
    });
  }

  async function connectGithub() {
    if (!clerkUser?.externalAccounts.some(account => account.provider === "github")) {
      setMessage("Add GitHub under Connected accounts, then return here and connect it to import activity.");
      openUserProfile();
      return;
    }
    await run("GitHub evidence retained privately. Review any new discovery or supporting update in your collection.", async () => {
      const token = await getToken();
      if (!token) throw new Error("Sign in again before connecting GitHub.");
      const response = await fetch("/api/connect/github", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const result: unknown = await response.json();
      const payload = result && typeof result === "object" ? result : {};
      if (!response.ok) {
        throw new Error("error" in payload && typeof payload.error === "string" ? payload.error : "GitHub connection failed.");
      }
      selectFirstResultSource(null);
      if ("propId" in payload && typeof payload.propId === "string") {
        openRelationship(payload.propId);
      } else {
        window.location.hash = "#private-collection-title";
      }
    });
  }

  async function submitDevin(form: FormData) {
    await run("Devin activity imported as an organization-scoped draft.", async () => {
      await connectDevin({
        organizationId: String(form.get("organizationId")),
        token: String(form.get("devinToken")),
      });
    });
  }

  function updateReview(
    propId: string,
    fallback: ReviewEdit,
    patch: Partial<ReviewEdit>,
  ) {
    setReviewEdits((current) => ({
      ...current,
      [propId]: { ...(current[propId]?.basis === fallback.basis ? current[propId] : fallback), ...patch },
    }));
  }

  function publicationSelections() {
    if (!state) return [];
    return explicitPublicationCards(
        state.cards.flatMap(card => card.product ? [{ ...card, product: card.product }] : []),
        reviewEdits, Boolean(state.privateInventoryAvailable),
      ).map(({ card, edit }) => {
        // Refresh is sent only while the card can still offer it (R09).
        const refreshConnector = edit.autoRefresh ? githubRefreshConnector(card, state.connectors, edit) : undefined;
        return {
          propId: card.prop._id,
          measurementEvidenceIds: edit.publish ? measurementSelections[card.prop._id] ?? [] : [],
          ...(state.privateInventoryAvailable ? { expectedRelationshipVersion: card.prop.relationshipVersion ?? 0 } : {}),
          publish: edit.publish,
          status: edit.status,
          level: edit.level,
          headline: edit.headline,
          note: edit.note,
          startedAt: edit.startedAt || undefined,
          startedAtSource: edit.startedAt
            ? ("USER_CONFIRMED" as const)
            : undefined,
          primaryLink: edit.linkUrl.trim() ? {
            type: edit.linkType,
            url: edit.linkUrl,
            label: edit.linkLabel,
          } : undefined,
          cost: edit.costAmount.trim() === "" ? undefined : costSchema.parse({
            amount: Number(edit.costAmount),
            currency: edit.costCurrency,
            cadence: edit.costCadence,
            basis: edit.costBasis,
            asOf: edit.costAsOf,
            period: edit.costPeriodStart || edit.costPeriodEnd
              ? { start: edit.costPeriodStart, end: edit.costPeriodEnd }
              : undefined,
          }),
          costVisibility: edit.costVisibility,
          activity:
            edit.publish && edit.approveActivity
              ? reviewActivity(card, { autoRefresh: Boolean(refreshConnector) })
              : undefined,
          usageLinkUrl: edit.publish && edit.includeUsageLink && reviewUsageLink(card) ? card.prop.supportingUrl : undefined,
          usageLinkLabel: edit.publish && edit.includeUsageLink && reviewUsageLink(card) ? edit.usageLinkLabel : undefined,
          autoRefresh: Boolean(refreshConnector),
          ...(refreshConnector ? { connectorId: refreshConnector._id, metricKey: "github.contributions" } : {}),
        };
      });
  }

  async function previewSharing() {
    if (!state) return;
    await run("Sharing preview is ready. Review it before deciding to publish.", async () => {
      const selections = publicationSelections();
      const result = await convex.query(api.onboarding.previewPublication, { selections });
      setPreview({ ...result, selections, basis: previewBasis });
    });
  }

  // Unpublish all (R15): the server removes every card, including older ones it
  // can't match to a relationship, after the same preview and approval.
  async function previewUnpublishAll() {
    if (!state) return;
    await run("Preview ready: no product cards would stay public. Your handle, name, bio and profile links stay public. Approve it to publish.", async () => {
      const result = await convex.query(api.onboarding.previewPublication, { selections: [], removeAllCards: true });
      setPreview({ ...result, selections: [], basis: previewBasis, removeAllCards: true });
    });
  }

  // Download my data (R15): every page of the owner-only export queries.
  async function downloadMyData() {
    await run("Your data was downloaded. Original files, retained original text and credentials are not included.", async () => {
      const exportedAt = new Date().toISOString();
      const [profile, relationships, evidence] = await Promise.all([
        convex.query(api.inventory.exportProfile, {}),
        collectPages(cursor => convex.query(api.inventory.exportRelationships, { paginationOpts: { numItems: 10, cursor } })),
        collectPages(cursor => convex.query(api.inventory.exportEvidence, { paginationOpts: { numItems: 10, cursor } })),
      ]);
      downloadJson(exportFilename(profile.handle, exportedAt), buildExport({ profile, relationships, evidence, exportedAt }));
    });
  }

  async function publish() {
    if (!preview || preview.basis !== previewBasis) {
      setMessage("Preview your current saved collection and sharing choices before publishing.");
      return;
    }
    await run("Your approved preview is now shared. Other private information remains private.", async () => {
      await publishSelected({ selections: preview.selections, expectedPublicationRevision: preview.revision, expectedPreviewHash: preview.previewHash,
        ...(preview.removeAllCards ? { removeAllCards: true } : {}) });
      setPreview(null);
      setReviewEdits({});
      setMeasurementSelections({});
    });
  }

  function setSelectedCostVisibility(visibility: CostVisibility) {
    if (!state) return;
    setReviewEdits(current => setReviewCostVisibility(
      state.cards.flatMap(card => card.product ? [{ ...card, product: card.product }] : []),
      current, visibility,
    ));
  }

  function connectorStatus(provider: "GITHUB" | "DEVIN") {
    return state?.connectors.filter(connector => connector.provider === provider).map(connector => <div className="connector-state" key={connector._id}>
      <p><strong>{connector.accountLabel}</strong> · {connector.status === "REVOKED" ? "Disconnected" : connector.status === "ERROR" ? "Needs attention" : "Connected"}</p>
      <p>{connector.lastSyncedAt ? `Last successful capture: ${new Date(connector.lastSyncedAt).toLocaleString()}.` : "No successful capture is recorded."} Earlier evidence and relationships remain retained.</p>
      {connector.lastError && <p role="status">The last refresh failed. Reconnect or retry; the previous capture is still available.</p>}
      {connector.status !== "REVOKED" && <button type="button" className="secondary-action" disabled={busy} onClick={() => void run("Disconnected. Retained evidence, private relationships, and previously approved public cards are unchanged.", () => revokeConnector({ connectorId: connector._id }))}>Disconnect {provider === "GITHUB" ? "GitHub" : "Devin"}</button>}
    </div>);
  }

  if (!state) return <main className="onboarding-shell">
    {setupFailed ? <>
      <p role="alert">We could not prepare your private collection. Retry account setup to continue. Nothing has been published.</p>
      <button type="button" className="primary-action" disabled={setupPending} onClick={() => {
        setSetupPending(true);
        setSetupAttempt(attempt => attempt + 1);
      }}>Retry account setup</button>
      {setupPending && <p role="status">Preparing your private collection…</p>}
    </> : <p role="status">Loading your profile…</p>}
  </main>;

  const publicIdentityClaimed = typeof state.hasClaimedPublicIdentity === "boolean"
    ? state.hasClaimedPublicIdentity : null;
  const handleState = state.hasPublicationAtCurrentHandle === true ? "published"
    : state.hasPublicationAtCurrentHandle === false && publicIdentityClaimed !== null ? "draft" : "unknown";
  const publicProfilePath = `/${encodeURIComponent(state.user.handle)}`;
  const publicProfileUrl = publicOrigin ? new URL(publicProfilePath, publicOrigin).href : publicProfilePath;
  const heldSlugs = state.cards.flatMap(card => card.product && isRelationshipConfirmed(card.prop) ? [card.product.slug] : []);
  const shareAllBasis = JSON.stringify({ cards: state.cards, user: previewedUser(state.user) });
  const hasAddress = handleState === "published" || publicIdentityClaimed === true;
  const firstResult = Boolean(state.privateInventoryAvailable && (source || state.cards.length === 0));
  const identityExtras = <>
    <label className="full">Short footer bio (optional)<textarea name="bio" defaultValue={state.user.bio} rows={2} /></label>
    <ProfileLinksFields links={state.user.profileLinks} preferredLinkUrl={state.user.preferredLinkUrl} />
  </>;
  // One form keeps every claimHandle field, and its folded panels stay mounted, so saving a handle never blanks the bio or
  // links below it. The browser can't point at a field it can't show, so a refused field opens the panel it sits in first.
  const identityForm = <form onSubmit={event => { event.preventDefault(); void submitProfile(new FormData(event.currentTarget)); }}
    onInvalidCapture={() => flushSync(() => setIdentityMoreOpen(true))} className="form-grid">
    <label>Handle<input key={`${handleState}:${state.user.handle}`} name="handle" defaultValue={handleState === "draft" && publicIdentityClaimed === false ? "" : state.user.handle} readOnly={handleState !== "draft"} aria-describedby="identity-handle-guidance" placeholder="your-handle" required /></label>
    <label>Display name<input name="displayName" defaultValue={state.user.displayName ?? clerkUser?.fullName ?? ""} required pattern={"[\\s\\S]*\\S[\\s\\S]*"} title="Enter a display name with at least one non-space character." /></label>
    {hasAddress ? identityExtras : <Collapsible className="full identity-more" open={identityMoreOpen} onOpenChange={setIdentityMoreOpen}>
      <CollapsibleTrigger className="collection-disclosure">Add a bio and links (optional)</CollapsibleTrigger>
      <CollapsiblePanel className="form-grid" keepMounted>{identityExtras}</CollapsiblePanel>
    </Collapsible>}
    <div className="action-row full"><button className="secondary-action" disabled={busy || handleState === "unknown"}>Save public identity</button></div>
  </form>;
  const focusHandle = () => {
    flushSync(() => setIdentityOpen(true));
    document.querySelector<HTMLInputElement>("#collection-profile input[name='handle']")?.focus();
  };

  return (
    <main className="onboarding-shell">
      <div className="onboarding-intro">
        <div>
          <p className="onboarding-kicker">PROPER RESPECT / YOUR COLLECTION</p>
          <h1>Your collection</h1>
        </div>
        <div>
          <UserButton appearance={{ elements: { avatarBox: { width: "3rem", height: "3rem" } } }} />
        </div>
        <p>
          Build your stack, check your collection, then choose a handle and what to share. Everything starts private.
        </p>
      </div>

      <nav className="collection-navigation" aria-label="Your collection workspace">
        <a href="#build-stack">Build your stack</a>
        <a href="#private-collection-title">Collection</a>
        <a href="#add-product">Add a tool</a>
        <a href="#collection-profile">Your handle</a>
        <a href="#collection-sharing">Sharing</a>
        <a href="#collection-sources">Sources</a>
      </nav>
      {message && <p className="message" role="status">{message}</p>}
      <StackPicker mode={{ kind: "signed-in", held: heldSlugs }} />
      {state.privateInventoryAvailable && <CollectionWalkthrough linesRequest={linesRequest} onPreview={() => setSharePreviewRequest(count => count + 1)} />}
      {state.brandEnrichmentAvailable && <CollectionBrandPreparation key={state.user._id} propIds={[...new Map(state.cards.filter(card => card.product).map(card => [card.prop.productId, card.prop._id])).values()]} />}
      {state.privateInventoryAvailable ? <OwnerCollection brandEnrichmentAvailable={Boolean(state.brandEnrichmentAvailable)} /> : <p role="status">Your collection is temporarily unavailable. Existing evidence remains unchanged.</p>}
      <AddProductForm onAdd={addManualProduct} onAdded={(propId, status) => { if (status === undefined) openRelationship(propId); }} />

      <section className="onboarding-panel collection-identity" id="collection-profile" aria-labelledby="collection-profile-title">
        <p className="onboarding-kicker">BEFORE YOU SHARE / YOUR HANDLE</p>
        <h2 id="collection-profile-title">{hasAddress ? "Your page address" : "Choose your handle"}</h2>
        {!hasAddress && <p>Your handle is the address of your public page. Your collection stays private while you choose it.</p>}
        {handleState === "published" && <p className="identity-address">Your page: <a href={publicProfileUrl} target="_blank" rel="noreferrer">{publicProfileUrl}</a></p>}
        {hasAddress && handleState !== "published" && <p className="identity-address">Your page address: <strong>{publicProfileUrl}</strong>{handleState === "draft" ? ". Nothing is public there until you share." : ""}</p>}
        <p id="identity-handle-guidance">{handleState === "published"
          ? "Changing a published handle needs a migration that the site owner checks first. You can still change your display name, bio and links here."
          : handleState === "unknown" ? "Public identity status is unavailable. Reload before saving."
            : publicIdentityClaimed ? "Your page is not published yet. You can change this handle until you share."
              : "You need a handle only to share. Pick one you are happy to show publicly."}</p>
        {hasAddress ? <Collapsible className="identity-change" open={identityOpen} onOpenChange={setIdentityOpen}>
          <CollapsibleTrigger className="collection-disclosure">{handleState === "published" ? "Change your name, bio or links" : "Change your handle or name"}</CollapsibleTrigger>
          <CollapsiblePanel keepMounted>{identityForm}</CollapsiblePanel>
        </Collapsible> : identityForm}
      </section>

      <section className="onboarding-panel" id="collection-sharing" aria-labelledby="collection-sharing-title">
        <p className="onboarding-kicker">SHARING / YOUR CHOICE</p>
        <h2 id="collection-sharing-title">Choose what to share</h2>
        <p>Private saving never publishes. Select saved cards, preview the information a visitor will see, and approve that version. Existing public cards stay unchanged unless you include or remove them here.</p>
        <ShareAllSection identityClaimed={publicIdentityClaimed} basis={shareAllBasis} profileUrl={publicProfileUrl} onSetUpIdentity={focusHandle}
          onAddLines={state.privateInventoryAvailable ? propIds => setLinesRequest({ propIds }) : undefined} previewRequest={sharePreviewRequest} />
        <fieldset>
          <legend>Cost visibility</legend>
          <p>Apply cost choices to selected cards, then review before publishing. Unmatched older public cards stay unchanged unless you explicitly select their saved relationships.</p>
          <div className="action-row">
            <button type="button" className="secondary-action" disabled={busy} onClick={() => setSelectedCostVisibility("PUBLIC")}>Show costs on selected cards</button>
            <button type="button" className="secondary-action" disabled={busy} onClick={() => setSelectedCostVisibility("PRIVATE")}>Keep selected costs private</button>
          </div>
        </fieldset>
        <div className="review-grid">
          {state?.cards.map((card, index) => {
            if (!card.product) return null;
            const savedCard = { ...card, product: card.product };
            const priorEdit = reviewEdits[card.prop._id];
            const edit = priorEdit && isCurrentReview(savedCard, priorEdit) ? priorEdit : defaultReview(savedCard);
            const confirmed = isRelationshipConfirmed(card.prop);
            return <AccountEvidence key={card.prop._id} propId={card.prop._id} productSlug={savedCard.product.slug}>{(evidence, progress) => {
              const destinationInput = {
                product: savedCard.product,
                links: card.links,
                associatedEvidence: evidence,
              };
              const privateDestination = privateCardPrimaryLink(destinationInput);
              const publicationOffer = offeredPrivatePublicationLink(destinationInput);
              return (
                <fieldset className="review-card" key={card.prop._id} disabled={busy} aria-label={`${savedCard.product.name} review`}>
                  <h3>{savedCard.product.name}</h3>
                  {progress}
                  <details>
                    <summary>Preview private card</summary>
                    <ProductCard audience="owner" index={index} relationshipConfirmed={confirmed} goTo={card.prop.goTo} card={{
                      product: savedCard.product,
                      status: card.prop.status,
                      level: card.prop.level,
                      headline: card.prop.headline,
                      uses: card.prop.uses,
                      credit: listedCredit(card.prop.credit),
                      note: card.prop.note,
                      startedAt: card.prop.startedAt,
                      activity: card.prop.activity,
                      cost: card.prop.cost,
                      primaryLink: privateDestination,
                    }} />
                  </details>
                  <MeasurementSharingChoices propId={card.prop._id} selected={measurementSelections[card.prop._id] ?? []} disabled={busy || !edit.publish}
                    onChange={ids => setMeasurementSelections(current => ({ ...current, [card.prop._id]: ids }))}
                    onReviewBasisChange={basis => setMeasurementReviewBasis(current => (current[card.prop._id] ?? "[]") === basis ? current : { ...current, [card.prop._id]: basis })} />
                  <details><summary>Product and evidence records</summary>
                    {state.brandEnrichmentAvailable && <ProductBrandControls propId={card.prop._id} />}
                    <ProductKnowledgePanel propId={card.prop._id} />
                    <PrivateEvidencePanel propId={card.prop._id} productName={savedCard.product.name} productSlug={savedCard.product.slug} disabled={busy}
                      onUseStartDate={state.privateInventoryAvailable ? undefined : date => updateReview(card.prop._id, edit, { startedAt: date })} />
                  </details>
                  {state.privateInventoryAvailable && <p>{confirmed
                    ? "These are your saved relationship details. Change them in your private collection above before publishing a new version."
                    : "Confirm and save this discovery in your private collection above before publishing it."}</p>}
                  <label className="review-toggle">
                    <input
                      type="checkbox"
                      checked={edit.publish}
                      disabled={state.privateInventoryAvailable && !confirmed}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          publish: event.target.checked,
                        })
                      }
                    />
                      Share this saved card
                  </label>
                  {card.isPublishedAtCurrentHandle === true && <>
                    <p>Already public at /{state.user.handle}. Its approved version stays unchanged until you include saved edits or change these publication choices.</p>
                    <button type="button" className="secondary-action" onClick={() => updateReview(card.prop._id, edit, { publish: true })}>Include saved version</button>
                  </>}
                  <details><summary>Information to include</summary>
                  <label className="review-field">
                    Relationship
                    <select
                      value={edit.status}
                      disabled={state.privateInventoryAvailable}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          status: event.target.value as ReviewEdit["status"],
                        })
                      }
                    >
                      {(["ACTIVE", "TESTING", "ARCHIVED"] as const).map(status => <option key={status} value={status}>
                        {status === edit.status ? cardStatusLabel(edit) : statusFallbackLabel(status)}
                      </option>)}
                    </select>
                  </label>
                  <label className="review-field">
                    When you started using it (optional)
                    <input
                      type="date"
                      value={edit.startedAt}
                      readOnly={state.privateInventoryAvailable}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          startedAt: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="review-field">
                    Headline
                    <input
                      value={edit.headline}
                      readOnly={state.privateInventoryAvailable}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          headline: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="review-field">
                    Public note
                    <textarea
                      value={edit.note}
                      readOnly={state.privateInventoryAvailable}
                      rows={3}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          note: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="review-field">
                    Primary link
                    <input
                      type="url"
                      value={edit.linkUrl}
                      onChange={(event) =>
                        updateReview(card.prop._id, edit, {
                          linkUrl: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="review-field">
                    Link purpose
                    <select value={edit.linkType} onChange={event => updateReview(card.prop._id, edit, { linkType: event.target.value as ReviewEdit["linkType"] })}>
                      <option value="CANONICAL">Product or account page</option>
                      {edit.linkType === "AFFILIATE" && <option value="AFFILIATE">My affiliate link</option>}
                      <option value="REFERRAL">My referral link</option>
                      <option value="INVITE">My invite link</option>
                    </select>
                  </label>
                  <p>Use your own referral or invite URL. It appears publicly only after you approve the sharing preview.</p>
                  {edit.linkType !== "AFFILIATE" && <Collapsible>
                    <CollapsibleTrigger className="collection-disclosure">More options</CollapsibleTrigger>
                    <CollapsiblePanel hiddenUntilFound>
                      <p>If this link pays you a commission, mark it. The card then shows the label Affiliate link.</p>
                      <button type="button" className="secondary-action" onClick={() => updateReview(card.prop._id, edit, { linkType: "AFFILIATE" })}>Mark this as my affiliate link</button>
                    </CollapsiblePanel>
                  </Collapsible>}
                  {publicationOffer && publicationOffer.url !== edit.linkUrl && <>
                    <p>Your private card opens {publicationOffer.url}. Visitors will use the primary link above until you choose otherwise and approve a preview.</p>
                    <button type="button" className="secondary-action" onClick={() => updateReview(card.prop._id, edit, {
                      linkUrl: publicationOffer.url,
                      linkType: publicationOffer.type,
                      linkLabel: publicationOffer.label,
                    })}>Use the private account page in this preview</button>
                  </>}
                  <fieldset>
                    <legend>Cost (optional)</legend>
                    <label className="review-field">
                      Amount
                      <input type="number" min="0" step="0.01" value={edit.costAmount}
                        onChange={event => updateReview(card.prop._id, edit, { costAmount: event.target.value })} />
                    </label>
                    <label className="review-field">
                      Currency
                      <input maxLength={3} value={edit.costCurrency}
                        onChange={event => updateReview(card.prop._id, edit, { costCurrency: event.target.value.toUpperCase() })} />
                    </label>
                    <label className="review-field">
                      Billing interval
                      <select value={edit.costCadence} onChange={event => updateReview(card.prop._id, edit, { costCadence: event.target.value as ReviewEdit["costCadence"] })}>
                        <option value="MONTHLY">Monthly</option><option value="ANNUAL">Annual</option><option value="ONE_TIME">One-time</option><option value="UNKNOWN">Unknown</option>
                      </select>
                    </label>
                    <label className="review-field">
                      Basis
                      <select value={edit.costBasis} onChange={event => updateReview(card.prop._id, edit, { costBasis: event.target.value as ReviewEdit["costBasis"] })}>
                        <option value="OWNER_REPORTED">Entered by me</option><option value="RECEIPT">From a receipt</option><option value="ESTIMATE">Estimate</option>
                      </select>
                    </label>
                    <label className="review-field">
                      Price as of
                      <input type="date" value={edit.costAsOf}
                        onChange={event => updateReview(card.prop._id, edit, { costAsOf: event.target.value })} />
                    </label>
                    <label className="review-field">
                      Billing period start (optional)
                      <input type="date" value={edit.costPeriodStart}
                        onChange={event => updateReview(card.prop._id, edit, { costPeriodStart: event.target.value })} />
                    </label>
                    <label className="review-field">
                      Billing period end (optional)
                      <input type="date" value={edit.costPeriodEnd}
                        onChange={event => updateReview(card.prop._id, edit, { costPeriodEnd: event.target.value })} />
                    </label>
                    <label className="review-toggle">
                      <input type="checkbox" checked={edit.costVisibility === "PUBLIC"}
                        onChange={event => updateReview(card.prop._id, edit, { costVisibility: event.target.checked ? "PUBLIC" : "PRIVATE" })} />
                      Show this cost publicly
                    </label>
                  </fieldset>
                  {card.prop.activity && (
                    <label className="review-toggle">
                      <input
                        type="checkbox"
                        checked={edit.approveActivity}
                        onChange={(event) =>
                          updateReview(card.prop._id, edit, {
                            approveActivity: event.target.checked,
                          })
                        }
                      />
                      Publish{" "}
                      {card.prop.activity.attributionScope.toLowerCase()} activity
                    </label>
                  )}
                  {githubRefreshConnector(savedCard, state.connectors, edit) && <>
                    <label className="review-toggle">
                      <input
                        type="checkbox"
                        checked={edit.autoRefresh}
                        onChange={(event) => updateReview(card.prop._id, edit, { autoRefresh: event.target.checked })}
                      />
                      Refresh daily from GitHub
                    </label>
                    <p>Updates this card&apos;s public GitHub contribution calendar once a day. To stop, uncheck this and publish again, or disconnect GitHub.</p>
                  </>}
                  {reviewUsageLink(savedCard) && <>
                    <label className="review-toggle">
                      <input
                        type="checkbox"
                        checked={edit.includeUsageLink}
                        onChange={(event) => updateReview(card.prop._id, edit, { includeUsageLink: event.target.checked })}
                      />
                      Show my work-sample link on the back of this card
                    </label>
                    <label className="review-field">
                      Link label
                      <select
                        value={edit.usageLinkLabel}
                        onChange={(event) => updateReview(card.prop._id, edit, { usageLinkLabel: event.target.value as ReviewEdit["usageLinkLabel"] })}
                      >
                        {USAGE_LINK_LABELS.map(label => <option key={label} value={label}>{usageLinkLabelText(label)}</option>)}
                      </select>
                    </label>
                    <p>Visitors open it on its own site, if its sharing settings let them. A screen recording can show other people’s data, like enriched contact rows in Clay, so check it first.</p>
                  </>}
                  </details>
                </fieldset>
              );
            }}</AccountEvidence>;
          })}
        </div>
        {sharing.status !== "Exhausted" && <div className="action-row">
          <p>Showing {state.cards.length} relationships for sharing. More remain to load; existing public cards stay unchanged.</p>
          <button type="button" className="secondary-action" disabled={sharing.status !== "CanLoadMore"} onClick={() => sharing.loadMore(25)}>Load more sharing choices</button>
        </div>}
        <div className="action-row">
          <button
            className="primary-action"
            type="button"
            onClick={previewSharing}
            disabled={busy || publicIdentityClaimed !== true}
          >
            Preview sharing
          </button>
          <span className="sharing-selection-count">{Object.keys(reviewEdits).length} card choice{Object.keys(reviewEdits).length === 1 ? "" : "s"} to review</span>
          {state.hasPublicationAtCurrentHandle === true && <a href={`/${state.user.handle}`} target="_blank" rel="noreferrer">Open current public page ↗</a>}
          {state.hasPublicationAtCurrentHandle === true && publicOrigin && <CopyProfileLink key={state.user.handle} url={new URL(`/${encodeURIComponent(state.user.handle)}`, publicOrigin).href} />}
        </div>
        {publicIdentityClaimed === false && <p>Ready to preview a public page? <a href="#collection-profile" onClick={focusHandle}>Set up your public identity</a> with a handle and display name. Social links are optional.</p>}
        {publicIdentityClaimed === null && <p>Public identity status is unavailable. Reload before previewing sharing.</p>}
        {state.hasPublicationAtCurrentHandle === false && <p>{publicIdentityClaimed === true ? `Nothing is published at /${state.user.handle} yet.` : "Nothing is published yet."}</p>}
        {state.hasPublicationAtCurrentHandle === true && <section className="unpublish-all" aria-labelledby="unpublish-all-title">
          <h3 id="unpublish-all-title">Remove every card</h3>
          <p>Unpublish all cards removes every product card from your public page after you preview and approve it. Your handle, display name, bio and profile links stay public. To take down the whole page,{" "}
            {/* A plain link: this component is also bundled without the Next router (tests/e2e/components.config.ts). */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/about/contact">ask through the contact page</a>.</p>
          <button type="button" className="secondary-action" onClick={() => void previewUnpublishAll()} disabled={busy}>Unpublish all cards</button>
        </section>}
        {/* A different preview (a new hash) starts unapproved. */}
        {preview && <SharingPreview key={`${preview.basis}:${preview.previewHash}`} profile={preview.profile} refreshAccounts={preview.refreshAccounts} current={preview.basis === previewBasis} busy={busy} onPublish={() => void publish()} searchListing={<SearchListingChoice onReady={setListingReady} />} searchListingReady={listingReady} />}
      </section>
      <section className="onboarding-panel" id="collection-sources" aria-labelledby="collection-sources-title">
        <p className="onboarding-kicker">SOURCES / OPTIONAL</p>
        <h2 id="collection-sources-title">Bring in supporting context</h2>
        <p>We ask what the evidence cannot answer. Signup, payment and observed use are different claims, and none of them proves continuous use.</p>
        <p>Gmail discovery uses separately authorized read-only access when this environment is configured. Signing in with Google does not grant mailbox access. Microsoft mailbox connection is not available yet.</p>
        <p>Sources bring discoveries and supporting context into your private collection. Your relationship and go-to choices remain yours.</p>
        {(firstResult || (!source && state.cards.length > 0)) && <FirstResultPanel mode={firstResult ? "first" : "additional"} source={firstResult ? source : null} busy={busy} onConnectGithub={connectGithub} />}
        <div className="connector-grid">
          <MailboxManagement available={state.mailboxAvailable === true} />
          <div className="connector-card">
            <strong>GitHub</strong>
            <p>Authorized account contributions. Account creation is separate from first use. A capture is a snapshot; no continuous coverage is implied.</p>
            {connectorStatus("GITHUB")}
            <button
              className="secondary-action"
              type="button"
              onClick={connectGithub}
              disabled={busy}
            >
              {state.connectors.some(connector => connector.provider === "GITHUB" && connector.status !== "REVOKED") ? "Refresh GitHub evidence" : "Connect GitHub"}
            </button>
          </div>
          <form className="connector-card" action={submitDevin}>
            <strong>Devin</strong>
            <p>Optional organization-scoped sessions, searches, and PRs.</p>
            {connectorStatus("DEVIN")}
            <label className="review-field">
              Organization ID
              <input name="organizationId" required />
            </label>
            <label className="review-field">
              Service token
              <input name="devinToken" type="password" required />
            </label>
            <button className="secondary-action" disabled={busy}>
              Connect Devin
            </button>
          </form>
          <form className="connector-card" action={uploadEvidence}>
            <strong>Upload an export or screenshot</strong>
            <p>Retain an original privately, up to 19 MiB. Supports PNG/JPEG/WebP/HEIC/HEIF, CSV/TSV, JSON/JSONL/NDJSON, PDF, XLS/XLSX/ODS, TXT/XML/HTML, and ZIP. Files are not parsed or unpacked automatically. Add selected observations with their period and scope from the product’s supporting details.</p>
            <label className="review-field">
              Product
              <select name="vendor" required defaultValue="Wispr Flow">
                <option>Wispr Flow</option>
                <option>NotebookLM</option>
                <option value="Devin">Devin (cloud)</option>
                <option>Devin Desktop</option>
                <option>Windsurf</option>
                <option>Greptile</option>
              </select>
            </label>
            <label className="review-field">
              Evidence file
              <input
                name="evidence"
                type="file"
                accept={EVIDENCE_UPLOAD_ACCEPT}
                required
              />
            </label>
            <button className="secondary-action" disabled={busy}>
              Upload privately
            </button>
          </form>
        </div>

      </section>

      <section className="onboarding-panel" id="collection-data" aria-labelledby="collection-data-title">
        <p className="onboarding-kicker">YOUR DATA</p>
        <h2 id="collection-data-title">Download your data</h2>
        <p>A JSON file with your profile, relationships, links, relationship history, and evidence details and observations. Original files, retained original text, and connector credentials are not included; the file lists everything else it leaves out. To remove an original, open the relationship in your private collection.</p>
        <button type="button" className="secondary-action" onClick={() => void downloadMyData()} disabled={busy}>Download my data</button>
      </section>
    </main>
  );
}

export function OnboardingClient({ publicOrigin }: { publicOrigin?: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { isLoaded } = useAuth();
  // Clerk renders nothing until it knows the session; the builder shell shows meanwhile.
  if (!isLoaded) return <SignedOutCollection session="checking" />;
  return (
    <Show when="signed-in" fallback={<SignedOutCollection session="signed-out" />}>
      {isAuthenticated ? <Builder publicOrigin={publicOrigin} /> : <main className="system-message">
        <p role="status">{isLoading ? "Verifying your session…" : "Could not verify your session. Reload this page to retry."}</p>
      </main>}
    </Show>
  );
}

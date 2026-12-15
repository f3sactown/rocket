"use client";

import { useState } from "react";
import {
  checkRegion,
  DEFAULT_CONFIG,
  isTakenNameError,
  loadPaxStatsIn,
  loadRegions,
  type Region,
  type RegionConfig,
} from "@/lib/regions";
import { NOT_SHARED, sheetIdFromUrl } from "@/lib/sheets";
import type { Json } from "@/lib/supabase/database.types";
import { createClient } from "@/lib/supabase/client";
import { allRegionsLanguage, ALL_REGIONS, useLoad } from "@/lib/use-region";
import { LANGUAGES, termsFor, type Language } from "@rocket/core";
import { setAccent } from "./theme-switcher";
import type { CurrentUser } from "./auth-provider";

/**
 * Saves the user's home region to their profile and account, and switches their organization (F3
 * or FiA) and accent color to the region's. `region` can also be every region of one organization
 * (for PAX who post across several), which has no single home region on the profile.
 */
export async function chooseRegion(
  userId: string,
  region: Region | { all: Language } | null,
) {
  const supabase = createClient();
  const single = region && "id" in region ? region : null;
  const all = region && "all" in region ? region.all : null;
  const { error } = await supabase
    .from("profiles")
    // Others' screens read the profile: one region, or which organization's regions (for showing
    // each workout's region by its AO).
    .update({ region_id: single?.id ?? null, region_scope: all })
    .eq("id", userId);
  // One name per region: another account there has this one's name.
  if (error)
    return isTakenNameError(error)
      ? `Your name is already taken in ${single?.name ?? "that region"} by someone on Rocket, so you can't join it with that name. Contact the developer if it's yours.`
      : error.message;
  const language = single?.language ?? all;
  // Only the first region chosen sets the accent color (Red for F3, Teal for FiA); after that,
  // the accent stays as the user has it.
  const { data: current } = await supabase.auth.getUser();
  const firstAccent = language && !current.user?.user_metadata?.accent;
  // The account copy is what the app reads; updating it refreshes every screen.
  const { error: authError } = await supabase.auth.updateUser({
    data: language
      ? {
          region_id: single?.id ?? ALL_REGIONS[all!],
          language,
          ...(firstAccent && { accent: language }),
        }
      : { region_id: null },
  });
  if (!authError && firstAccent) setAccent(language);
  return authError?.message;
}

/** Region choice, the user's totals from the region's sheet, and adding a new region. */
/** Where a region's sheet is shared, and who's told about a new one. */
const REGION_EMAIL = "f3sactown@gmail.com";
const REGION_MAIL = `mailto:${REGION_EMAIL}?subject=${encodeURIComponent("Add my region to Rocket")}&body=${encodeURIComponent("Region name:\nGoogle Sheet link:\n")}`;

export function RegionSettings({ user }: { user: CurrentUser }) {
  const regions = useLoad(() => loadRegions(), []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const region = regions.value?.find((r) => r.id === user.regionId) ?? null;
  // "All F3 regions" or "All FiA regions", for PAX who post across several.
  const all = allRegionsLanguage(user.regionId);
  const covered = all
    ? (regions.value ?? []).filter((r) => r.language === all)
    : region
      ? [region]
      : [];

  async function choose(region: Region | { all: Language } | null) {
    setSaving(true);
    setError(null);
    const message = await chooseRegion(user.id, region);
    if (message) setError(message);
    setSaving(false);
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="label flex flex-col gap-1.5">
        Your region
        <select
          value={user.regionId ?? ""}
          disabled={saving || !regions.value}
          onChange={(e) => {
            const allOf = allRegionsLanguage(e.target.value);
            choose(
              allOf
                ? { all: allOf }
                : (regions.value?.find((r) => r.id === e.target.value) ?? null),
            );
          }}
          className="input"
        >
          <option value="">
            {regions.value ? "None" : "Loading regions…"}
          </option>
          {regions.value?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
          {/* For PAX who post across several regions of one organization. */}
          {LANGUAGES.filter((l) =>
            regions.value?.some((r) => r.language === l.value),
          ).map((l) => (
            <option key={l.value} value={ALL_REGIONS[l.value]}>
              All {termsFor(l.value).org} regions
            </option>
          ))}
        </select>
      </label>
      {(error || regions.error) && (
        <p className="text-sm text-accent">{error || regions.error}</p>
      )}

      {region && (
        <p className="-mt-2 text-xs text-muted">
          {region.synced_at
            ? `Updated from the sheet every night · last ${new Date(region.synced_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
            : "Reading the sheet live until tonight's update."}
          {region.sync_error && (
            <span className="block text-accent">
              Last update failed: {region.sync_error}
            </span>
          )}
        </p>
      )}
      {all && (
        <p className="-mt-2 text-xs text-muted">
          Uses every {termsFor(all).org} region&apos;s AOs and PAX:{" "}
          {covered.map((r) => r.name).join(", ") || "none yet"}. Your totals
          below add them all up.
        </p>
      )}
      {covered.length > 0 && <RegionStats regions={covered} name={user.name} />}

      {/* Only for someone with no region of their own: none chosen, or all of F3's or FiA's. */}
      {!region && (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-sm text-ink-soft">
          <h3 className="font-semibold text-ink">Getting your region added</h3>
          <p>
            Rocket reads each region&apos;s Google Sheet (its AOs, roster and
            attendance). To add yours:
          </p>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5">
            <li>
              In the sheet, tap <strong>Share</strong>. Under{" "}
              <strong>General access</strong>, choose{" "}
              <strong>Anyone with the link</strong> with view only access
              (Viewer). Or, to keep it private, share it with{" "}
              <strong>{REGION_EMAIL}</strong> as a Viewer.
            </li>
            <li>
              Email{" "}
              <a href={REGION_MAIL} className="link">
                {REGION_EMAIL}
              </a>{" "}
              with your region&apos;s name and the sheet&apos;s link, so we know
              to add it.
            </li>
          </ol>
        </div>
      )}
    </div>
  );
}

/** The user's total posts and Qs, matched by their name in the regions' attendance records. */
function RegionStats({ regions, name }: { regions: Region[]; name: string }) {
  const stats = useLoad(
    () => loadPaxStatsIn(regions, name),
    [regions.map((r) => r.id).join(), name],
  );
  return (
    <div className="rounded-xl border border-line px-4 py-3">
      {stats.loading && (
        <p className="text-sm text-muted">Loading your totals…</p>
      )}
      {stats.error && <p className="text-sm text-accent">{stats.error}</p>}
      {stats.value && (
        <div className="flex items-baseline gap-6">
          <span className="text-sm text-ink-soft">
            <span className="mr-1.5 font-mono text-2xl text-ink">
              {stats.value.posts}
            </span>
            posts
          </span>
          <span className="text-sm text-ink-soft">
            <span className="mr-1.5 font-mono text-2xl text-ink">
              {stats.value.qs}
            </span>
            Qs
          </span>
          <span className="ml-auto text-xs text-muted">as {name}</span>
        </div>
      )}
    </div>
  );
}

type Field = { key: string; label: string; optional?: boolean };

const ATTENDANCE_FIELDS: Field[] = [
  { key: "date", label: "Date" },
  { key: "ao", label: "AO name" },
  { key: "pax", label: "PAX name" },
  { key: "post", label: "Post (1 per post)" },
  { key: "q", label: "Q (1 when they Q'd)" },
];

type TabKey = Exclude<keyof RegionConfig, "moreAttendance">;

const SECTIONS: {
  key: TabKey;
  title: string;
  hint: string;
  fields: Field[];
}[] = [
  {
    key: "sites",
    title: "AOs",
    hint: "The tab listing each AO (site).",
    fields: [
      { key: "ao", label: "AO name" },
      { key: "address", label: "Address" },
      { key: "location", label: "Location (e.g. park)", optional: true },
      { key: "day", label: "Day", optional: true },
      { key: "time", label: "Time", optional: true },
      { key: "retired", label: "Retired (Y = hidden)", optional: true },
    ],
  },
  {
    key: "roster",
    title: "Roster",
    hint: "The tab listing every PAX.",
    fields: [{ key: "name", label: "PAX name" }],
  },
  {
    key: "attendance",
    title: "Attendance",
    hint: "The tab with one row per PAX per workout.",
    fields: ATTENDANCE_FIELDS,
  },
];

/** One tab's name and the headers of its columns. */
function TabFields({
  title,
  hint,
  fields,
  values,
  onChange,
  onRemove,
}: {
  title: string;
  hint: string;
  fields: Field[];
  values: object;
  onChange: (key: string, value: string) => void;
  onRemove?: () => void;
}) {
  const value = (key: string) =>
    (values as Record<string, string | undefined>)[key] ?? "";
  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-ink">{title}</legend>
      <p className="-mt-1 text-xs text-muted">
        {hint} Use the tab name and the column headers exactly as they appear in
        the sheet.
      </p>
      <label className="label flex flex-col gap-1.5">
        Tab name
        <input
          required
          value={value("sheet")}
          onChange={(e) => onChange("sheet", e.target.value)}
          className="input"
        />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <label
            key={field.key}
            className="label flex flex-col gap-1.5 text-xs"
          >
            {field.label} column
            {field.optional && (
              <span className="font-normal text-muted">
                optional, leave blank if none
              </span>
            )}
            <input
              required={!field.optional}
              value={value(field.key)}
              onChange={(e) => onChange(field.key, e.target.value)}
              className="input text-sm"
            />
          </label>
        ))}
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="link self-start text-sm"
        >
          Remove this tab
        </button>
      )}
    </fieldset>
  );
}

/**
 * Adds a region, or changes one (given `region`): its name, Google Sheet and which tabs and columns
 * hold the data. Only admins can save (the Admin page).
 */
export function RegionForm({
  region,
  onCancel,
  onSaved,
}: {
  region?: Region;
  onCancel: () => void;
  onSaved: (region: Region) => void;
}) {
  const [name, setName] = useState(region?.name ?? "");
  const [language, setLanguage] = useState<Language>(region?.language ?? "f3");
  const [sheet, setSheet] = useState(
    region
      ? `https://docs.google.com/spreadsheets/d/${region.sheet_id}/edit`
      : "",
  );
  const [config, setConfig] = useState<RegionConfig>(
    region?.config ?? DEFAULT_CONFIG,
  );
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  // Why the sheet's check failed, if it did: it can still be saved, e.g. a sheet that isn't public
  // (the nightly sync reads it as Rocket's Google account, if it's shared with that).
  const [failed, setFailed] = useState<"private" | "other" | null>(null);
  const sheetId = sheetIdFromUrl(sheet);

  const update = (section: TabKey, key: string, value: string) =>
    setConfig((current) => ({
      ...current,
      [section]: { ...current[section], [key]: value },
    }));

  async function check() {
    setBusy(true);
    setStatus(null);
    setFailed(null);
    try {
      setStatus({ text: await checkRegion(sheetId, config), error: false });
      return true;
    } catch (error) {
      const message = (error as Error).message;
      setFailed(message === NOT_SHARED ? "private" : "other");
      setStatus({ text: message, error: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent | null, unchecked = false) {
    event?.preventDefault();
    if (!unchecked && !(await check())) return;
    setBusy(true);
    const fields = {
      name: name.trim(),
      sheet_id: sheetId,
      language,
      config: config as unknown as Json,
    };
    const table = createClient().from("regions");
    const { data, error } = await (
      region ? table.update(fields).eq("id", region.id) : table.insert(fields)
    )
      .select("id, name, sheet_id, language, config, created_by")
      .single();
    setBusy(false);
    if (error)
      return setStatus({
        text: error.message.includes("duplicate")
          ? "A region with that name already exists."
          : error.message,
        error: true,
      });
    onSaved(data as unknown as Region);
  }

  return (
    <form
      onSubmit={save}
      className="flex flex-col gap-4 rounded-2xl border border-line-strong p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold text-ink">
          {region ? `Change ${region.name}` : "Add a region"}
        </h3>
        <p className="text-sm text-muted">
          Rocket reads the region&apos;s Google Sheet for AOs, PAX names and
          attendance. Share the sheet so anyone with the link can view it, or
          with Rocket&apos;s Google account (read by the nightly sync only).
        </p>
      </div>
      <label className="label flex flex-col gap-1.5">
        Region name
        <input
          required
          placeholder="F3 Example"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="input"
        />
      </label>
      <div className="flex flex-col gap-1.5">
        <span className="label">Organization</span>
        <div
          role="radiogroup"
          aria-label="Organization"
          className="inline-flex gap-1 self-start rounded-full border border-line bg-panel p-1"
        >
          {LANGUAGES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={language === option.value}
              onClick={() => setLanguage(option.value)}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                language === option.value
                  ? "bg-surface-raised text-ink shadow-sm"
                  : "text-muted hover:text-ink"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted">
          Members who choose this region get its wording and color.
        </span>
      </div>
      <label className="label flex flex-col gap-1.5">
        Google Sheet link
        <input
          required
          placeholder="https://docs.google.com/spreadsheets/d/…"
          value={sheet}
          onChange={(e) => setSheet(e.target.value)}
          className="input"
        />
      </label>

      {SECTIONS.map((section) => (
        <TabFields
          key={section.key}
          title={section.title}
          hint={section.hint}
          fields={section.fields}
          values={config[section.key]}
          onChange={(key, value) => update(section.key, key, value)}
        />
      ))}
      {(config.moreAttendance ?? []).map((tab, i) => (
        <TabFields
          key={i}
          title={`Attendance tab ${i + 2}`}
          hint="Another tab with one row per PAX per workout, e.g. earlier years kept apart; its posts and Qs are added to the first's."
          fields={ATTENDANCE_FIELDS}
          values={tab}
          onChange={(key, value) =>
            setConfig((current) => ({
              ...current,
              moreAttendance: (current.moreAttendance ?? []).map((t, j) =>
                j === i ? { ...t, [key]: value } : t,
              ),
            }))
          }
          onRemove={() =>
            setConfig((current) => ({
              ...current,
              moreAttendance: (current.moreAttendance ?? []).filter(
                (_, j) => j !== i,
              ),
            }))
          }
        />
      ))}
      <button
        type="button"
        onClick={() =>
          setConfig((current) => ({
            ...current,
            // Its columns start as the first tab's; most sheets name them the same.
            moreAttendance: [
              ...(current.moreAttendance ?? []),
              { ...current.attendance, sheet: "" },
            ],
          }))
        }
        className="link self-start text-sm"
      >
        + Add another attendance tab
      </button>

      {status && (
        <p
          className={`text-sm ${status.error ? "text-accent" : "text-ink-soft"}`}
        >
          {status.text}
        </p>
      )}
      {failed && (
        <div className="flex flex-col items-start gap-2 rounded-xl border border-line p-3 text-sm text-ink-soft">
          <p>
            {failed === "private"
              ? "Shared with Rocket's Google account instead? Save it anyway: the columns can't be checked here, and its AOs, roster and totals show after the next nightly sync (or run Sync region data in GitHub Actions)."
              : "Sure it's right (a private sheet can't always be checked here)? Save it anyway, and the next nightly sync reads it (or run Sync region data in GitHub Actions)."}{" "}
            Any problem shows as its sync error.
          </p>
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void save(null, true)}
            className="rounded-full border border-line-strong px-4 py-2 font-medium text-ink transition hover:border-accent/60 disabled:opacity-50"
          >
            Save anyway
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={busy || !sheetId}
          onClick={check}
          className="rounded-full border border-line-strong px-4 py-2 text-sm font-medium text-ink transition hover:border-accent/60 disabled:opacity-50"
        >
          {busy ? "Checking…" : "Check sheet"}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-full border border-accent/60 bg-accent-soft px-4 py-2 text-sm font-medium text-ink transition disabled:opacity-50"
        >
          Save region
        </button>
        <button type="button" onClick={onCancel} className="link">
          Cancel
        </button>
      </div>
    </form>
  );
}

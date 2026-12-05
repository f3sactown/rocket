"use client";

import {
  DEFAULT_INTRODUCTION,
  FIA_DISCLAIMER,
  type Language,
} from "@rocket/core";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "./auth-provider";
import { SaveIcon, StarIcon, TemplatesIcon } from "./icons";

export interface SectionTemplate {
  id: string;
  section: string;
  name: string;
  body: string;
  /** Pre-fills this section in new workouts or backblasts. At most one per section. */
  is_default: boolean;
}

/** The columns the app reads for a template. */
export const TEMPLATE_COLUMNS = "id, section, name, body, is_default";

/** Sections whose saved templates can be marked the default: all of them. */
export const DEFAULTABLE_SECTIONS = [
  "introduction",
  "warmup",
  "thang",
  "cooldown",
  "announcements",
  "wordsOfWisdom",
  "secondF",
];

/** Templates that ship with the app, offered alongside the user's own. */
export type BuiltInTemplate = Pick<SectionTemplate, "name" | "body">;

/**
 * The built-in templates for each section, by organization: F3's welcome, mission, principles and
 * credo, or FiA's disclaimer, for the Introduction.
 */
export function builtInTemplates(
  language: Language,
): Partial<Record<string, BuiltInTemplate[]>> {
  return {
    introduction:
      language === "f3"
        ? [{ name: "F3 standard", body: DEFAULT_INTRODUCTION }]
        : [{ name: "FiA Disclaimer", body: FIA_DISCLAIMER }],
  };
}

/** Saves which built-in template (by name) is each section's default, in the account's metadata. */
async function saveBuiltInDefault(
  current: Record<string, string>,
  section: string,
  name: string | null,
) {
  const next = { ...current };
  if (name) next[section] = name;
  else delete next[section];
  return createClient().auth.updateUser({ data: { builtin_defaults: next } });
}

/** Save and load buttons for one workout or backblast section, with their inline panels. */
export function SectionTemplates({
  userId,
  section,
  label,
  body,
  preview,
  templates,
  builtIns = [],
  onLoad,
  onTemplatesChange,
}: {
  userId: string;
  section: string;
  label: string;
  /** The section's current content, as stored in a template. */
  body: string;
  /** Turns a template body into a one-line preview. */
  preview?: (body: string) => string;
  templates: SectionTemplate[];
  builtIns?: BuiltInTemplate[];
  onLoad: (body: string) => void;
  onTemplatesChange: (
    update: (all: SectionTemplate[]) => SectionTemplate[],
  ) => void;
}) {
  const [mode, setMode] = useState<"save" | "load" | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isEmpty = !body.trim() || body === "[]";
  // Which built-in template is each section's default, if one is (instead of a saved one).
  const builtInDefaults = useAuth().user?.builtInDefaults ?? {};
  const builtInDefault = builtInDefaults[section] ?? null;
  const mine = templates.filter((t) => t.section === section);
  const summarize = preview ?? ((text: string) => text.trim().split("\n")[0]);

  function toggle(next: "save" | "load") {
    setMode(mode === next ? null : next);
    setError(null);
  }

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    const { data, error } = await createClient()
      .from("section_templates")
      .upsert(
        { owner_id: userId, section, name: trimmed, body },
        { onConflict: "owner_id,section,name" },
      )
      .select(TEMPLATE_COLUMNS)
      .single();
    setBusy(false);
    if (error) return setError(error.message);
    onTemplatesChange((all) => [...all.filter((t) => t.id !== data.id), data]);
    setName("");
    setMode(null);
  }

  function load(template: BuiltInTemplate) {
    if (
      !isEmpty &&
      body !== template.body &&
      !confirm(`Replace the current ${label} text?`)
    )
      return;
    onLoad(template.body);
    setMode(null);
  }

  /** Makes a template this section's default, or stops it being the default. */
  async function toggleDefault(template: SectionTemplate) {
    const supabase = createClient();
    const makeDefault = !template.is_default;
    // Clear the current default first: only one template per section can be the default.
    const { error: clearError } = await supabase
      .from("section_templates")
      .update({ is_default: false })
      .eq("owner_id", userId)
      .eq("section", section)
      .eq("is_default", true);
    if (clearError) return setError(clearError.message);
    if (makeDefault) {
      const { error } = await supabase
        .from("section_templates")
        .update({ is_default: true })
        .eq("id", template.id);
      if (error) return setError(error.message);
      // A saved template as the default replaces a built-in one.
      if (builtInDefault) {
        const { error } = await saveBuiltInDefault(
          builtInDefaults,
          section,
          null,
        );
        if (error) return setError(error.message);
      }
    }
    onTemplatesChange((all) =>
      all.map((t) =>
        t.section === section
          ? { ...t, is_default: makeDefault && t.id === template.id }
          : t,
      ),
    );
  }

  /** Makes a built-in template this section's default (clearing a saved one), or stops it. */
  async function toggleBuiltInDefault(template: BuiltInTemplate) {
    const makeDefault = builtInDefault !== template.name;
    if (makeDefault) {
      const { error } = await createClient()
        .from("section_templates")
        .update({ is_default: false })
        .eq("owner_id", userId)
        .eq("section", section)
        .eq("is_default", true);
      if (error) return setError(error.message);
      onTemplatesChange((all) =>
        all.map((t) =>
          t.section === section ? { ...t, is_default: false } : t,
        ),
      );
    }
    const { error } = await saveBuiltInDefault(
      builtInDefaults,
      section,
      makeDefault ? template.name : null,
    );
    if (error) setError(error.message);
  }

  async function remove(template: SectionTemplate) {
    if (!confirm(`Delete the "${template.name}" template?`)) return;
    const { error } = await createClient()
      .from("section_templates")
      .delete()
      .eq("id", template.id);
    if (error) return setError(error.message);
    onTemplatesChange((all) => all.filter((t) => t.id !== template.id));
  }

  return (
    <>
      <span data-tour="templates" className="flex shrink-0 items-center gap-1">
        <IconButton
          label={`Save ${label} as a template`}
          active={mode === "save"}
          disabled={isEmpty}
          onClick={() => toggle("save")}
        >
          <SaveIcon />
        </IconButton>
        <IconButton
          label={`Load a saved ${label} template`}
          active={mode === "load"}
          onClick={() => toggle("load")}
        >
          <TemplatesIcon />
          {mine.length > 0 && (
            <span className="font-mono text-xs">{mine.length}</span>
          )}
        </IconButton>
      </span>

      {mode && (
        <div className="order-last min-w-0 basis-full rounded-xl border border-line bg-surface p-3 text-sm">
          {mode === "save" ? (
            <div className="flex gap-2">
              <input
                autoFocus
                placeholder="Template name"
                aria-label="Template name"
                list={`${section}-template-names`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    save();
                  }
                }}
                className="input min-w-0 flex-1 py-2"
              />
              <datalist id={`${section}-template-names`}>
                {mine.map((t) => (
                  <option key={t.id} value={t.name} />
                ))}
              </datalist>
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={save}
                className="rounded-lg border border-line-strong px-3 font-medium text-ink transition hover:border-accent/60 disabled:opacity-40"
              >
                {busy ? "…" : "Save"}
              </button>
            </div>
          ) : mine.length + builtIns.length === 0 ? (
            <p className="text-muted">
              No saved {label} templates yet. Use the save icon to add one.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {DEFAULTABLE_SECTIONS.includes(section) &&
                mine.length + builtIns.length > 0 && (
                  <li className="px-2 pb-1 text-xs text-muted">
                    Star a template to fill it in every time you start a new
                    one.
                  </li>
                )}
              {builtIns.map((t) => (
                <TemplateRow
                  key={t.name}
                  name={t.name}
                  tag="Built-in"
                  preview={summarize(t.body)}
                  onLoad={() => load(t)}
                  isDefault={builtInDefault === t.name}
                  onToggleDefault={
                    DEFAULTABLE_SECTIONS.includes(section)
                      ? () => toggleBuiltInDefault(t)
                      : undefined
                  }
                />
              ))}
              {mine.map((t) => (
                <TemplateRow
                  key={t.id}
                  name={t.name}
                  preview={summarize(t.body)}
                  onLoad={() => load(t)}
                  onDelete={() => remove(t)}
                  isDefault={t.is_default}
                  onToggleDefault={
                    DEFAULTABLE_SECTIONS.includes(section)
                      ? () => toggleDefault(t)
                      : undefined
                  }
                />
              ))}
            </ul>
          )}
          {error && <p className="mt-2 text-accent">{error}</p>}
        </div>
      )}
    </>
  );
}

function IconButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`flex items-center gap-1 rounded-lg p-1.5 transition-colors disabled:opacity-30 ${
        active ? "bg-accent-soft text-accent" : "text-muted hover:text-accent"
      }`}
    >
      {children}
    </button>
  );
}

function TemplateRow({
  name,
  tag,
  preview,
  onLoad,
  onDelete,
  isDefault,
  onToggleDefault,
}: {
  name: string;
  tag?: string;
  preview: string;
  onLoad: () => void;
  onDelete?: () => void;
  isDefault?: boolean;
  onToggleDefault?: () => void;
}) {
  return (
    <li className="flex items-center gap-2">
      <button
        type="button"
        onClick={onLoad}
        className="flex min-w-0 flex-1 flex-col rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover"
      >
        <span className="flex items-center gap-2 font-medium text-ink">
          {name}
          {tag && <span className="text-xs font-normal text-muted">{tag}</span>}
          {isDefault && (
            <span className="text-xs font-normal text-accent">Default</span>
          )}
        </span>
        <span className="truncate text-muted">{preview || "—"}</span>
      </button>
      {onToggleDefault && (
        <button
          type="button"
          aria-label={
            isDefault
              ? `Stop using ${name} as the default`
              : `Make ${name} the default`
          }
          title={
            isDefault ? "Filled in when you start a new one" : "Make default"
          }
          aria-pressed={isDefault}
          onClick={onToggleDefault}
          className={`rounded-lg p-1.5 transition-colors ${
            isDefault ? "text-accent" : "text-muted hover:text-accent"
          }`}
        >
          <StarIcon filled={isDefault} />
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          aria-label={`Delete the ${name} template`}
          onClick={onDelete}
          className="link px-2 text-lg"
        >
          ×
        </button>
      )}
    </li>
  );
}

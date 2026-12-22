"use client";

import { useVisibleTop } from "@/lib/visible-top";
import {
  attendeeFromName,
  joinQs,
  qNames,
  backblastParts,
  copyText,
  formatDate,
  thangText,
  type Thang,
  formatBackblast,
  termsFor,
  titleCase,
  type Language,
  paxCount,
  type Backblast,
} from "@rocket/core";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  loadRosterIn,
  loadSitesIn,
  nextDateOn,
  sitesByDay,
} from "@/lib/regions";
import { useLoad, useRegionScope } from "@/lib/use-region";
import { useConnection } from "@/lib/connection";
import { useWorkoutLink } from "@/lib/workout-link";
import { AttendanceInput } from "./attendance-input";
import { ConditionsField } from "./conditions-field";
import { LibraryButton } from "./library-picker";
import { QPicker } from "./q-picker";
import { ThangsInput } from "./thangs-input";
import { Regulars } from "./regulars";
import { useAuth } from "./auth-provider";
import { ArrowIcon, PlayIcon, SkipIcon, TrashIcon } from "./icons";
import { tourRunning } from "./app-tour";
import { ProtectedText } from "./protected-text";
import {
  SectionTemplates,
  builtInTemplates,
  type BuiltInTemplate,
  type SectionTemplate,
} from "./section-templates";

type TextKey =
  | "introduction"
  | "warmup"
  | "thang"
  | "cooldown"
  | "notes"
  | "announcements"
  | "wordsOfWisdom"
  | "secondF";

/** One page of the backblast form. */
type Step =
  | { kind: "basics"; title: string; hint: string }
  | {
      kind: "text";
      name: TextKey;
      title: string;
      hint: string;
      builtIns?: BuiltInTemplate[];
      /** Whether the page has no saved templates. */
      noTemplates?: boolean;
      /** Marked "Optional" beside its title. */
      optional?: boolean;
    }
  | { kind: "attendance"; title: string; hint: string }
  /** A backblast's copy of its workout's sections, all on one page. */
  | { kind: "workout"; title: string; hint: string }
  | { kind: "review"; title: string; hint: string };

/** Which form: the workout (the plan) or the backblast written from it. */
export type FormMode = "workout" | "backblast";

/** The workout sections a backblast shows on its Workout page, below the basics. */
const WORKOUT_TEXT: TextKey[] = [
  "introduction",
  "warmup",
  "thang",
  // FiA's only (see `cooldown` in termsFor).
  "cooldown",
  "wordsOfWisdom",
];

/** Every page either form can have, worded for the user's vocabulary, by key. */
function allSteps(language: Language): Step[] {
  const terms = termsFor(language);
  return [
    {
      kind: "basics",
      title: "Basics",
      hint: `The title, AO, date and time for this ${terms.beatdown}.`,
    },
    {
      kind: "text",
      name: "introduction",
      title: "Introduction",
      hint: "The preamble to include the mission statement, core principles, disclaimer, and credo",
      // A built-in template for each organization: F3's welcome, mission, principles and credo, or
      // FiA's disclaimer.
      builtIns: builtInTemplates(language).introduction,
    },
    {
      kind: "text",
      name: "warmup",
      title: terms.warmup,
      hint: "Stretches and warm-up to target muscle groups the PAX will be using during the workout",
    },
    {
      kind: "text",
      name: "thang",
      title: terms.thang,
      hint: "The actual workout",
    },
    {
      kind: "text",
      name: "cooldown",
      title: "Cooldown",
      optional: true,
      hint: "Stretches and a cool-down to finish the workout",
    },
    {
      kind: "text",
      name: "notes",
      title: "Notes",
      hint: "Anything else about the workout",
      noTemplates: true,
    },
    {
      kind: "workout",
      title: "Workout",
      hint: "The workout this backblast is for: its title, AO, date and time, and its sections. Change anything that went differently.",
    },
    {
      kind: "attendance",
      title: "Name-o-rama",
      hint: "The Q and the names of the PAX who attended. The Q is counted automatically. Mark downrange PAX with their home region, FNGs with who invited them, and 2.0s.",
    },
    {
      kind: "text",
      name: "announcements",
      title: "Announcements",
      optional: true,
      // The same in a workout and its backblast: a change to either is made to the other.
      hint: "The site Q will have the normal announcements, this is a place for any other announcements that need to be said. A workout and its backblast share them.",
    },
    {
      kind: "text",
      name: "wordsOfWisdom",
      title: terms.wordsOfWisdom,
      hint: "The wisdom you'd like to bestow onto the PAX this day",
    },
    {
      kind: "text",
      name: "secondF",
      title: terms.secondF,
      hint: "Usually coffee",
    },
    {
      kind: "review",
      title: "Review",
      hint: "What gets copied, split into its three parts here for checking (the copied text has no headings). Tap a section to change it.",
    },
  ];
}

/** The pages of a workout or a backblast, in order. */
function stepsFor(language: Language, mode: FormMode): Step[] {
  const all = allSteps(language);
  const text = (name: TextKey) =>
    all.find((step) => step.kind === "text" && step.name === name)!;
  const kind = (k: Step["kind"]) => all.find((step) => step.kind === k)!;
  return mode === "workout"
    ? [
        kind("basics"),
        text("introduction"),
        text("warmup"),
        text("thang"),
        // FiA's forms have a Cooldown after the workout; F3's don't.
        ...(termsFor(language).cooldown ? [text("cooldown")] : []),
        {
          ...text("notes"),
          hint: "Notes for you as the Q only. No one else sees them, and they're left out when the workout is copied or shared.",
        },
        // FiA's CoT comes before Announcements; F3's Words of Wisdom after.
        ...(termsFor(language).cotFirst
          ? [text("wordsOfWisdom"), text("announcements")]
          : [text("announcements"), text("wordsOfWisdom")]),
        { ...kind("review"), hint: "The workout as it will be copied." },
      ]
    : [
        kind("workout"),
        text("notes"),
        kind("attendance"),
        text("announcements"),
        text("secondF"),
        kind("review"),
      ];
}

/** Text with more added on its own line. */
export function appendText(current: string | undefined, more: string): string {
  const text = current?.trimEnd() ?? "";
  return text ? `${text}\n${more}` : more;
}

/** Today's date (YYYY-MM-DD) where the user is. */
function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The title for each text section, for the Workout page's fields. */
function textTitle(steps: Step[], name: TextKey): string {
  const step = steps.find((s) => s.kind === "text" && s.name === name);
  return step?.title ?? name;
}

/** Whether a page has anything filled in, for the progress bar and review list. */
function isFilled(
  step: Step,
  backblast: Backblast,
  /** Saved for later: a title is all its Basics need (no date yet, the AO optional). */
  later = false,
): boolean {
  switch (step.kind) {
    case "basics":
    case "workout":
      if (later && step.kind === "basics")
        return Boolean(backblast.title.trim());
      return Boolean(
        backblast.title.trim() && backblast.date && backblast.ao.trim(),
      );
    case "text":
      return Boolean(backblast[step.name]?.trim());
    case "attendance":
      return backblast.attendees.length > 0 || qNames(backblast).length > 0;
    case "review":
      return false;
  }
}

/** The AO menu's choice for typing an AO that isn't listed. */
const OTHER_AO = "__other";

export function BackblastForm({
  mode = "backblast",
  heading,
  status,
  saveLabel,
  initial,
  onChange,
  onSave,
  onDiscard,
  userId,
  initialTemplates,
  fixedDate,
  onRun,
  savedForLater = false,
}: {
  mode?: FormMode;
  heading: string;
  /** Short save state shown in the header, e.g. "Draft saved". */
  status: string;
  saveLabel: string;
  initial: Backblast;
  /** Called after every edit, with the whole backblast. */
  onChange: (backblast: Backblast) => void;
  /** Publishes the backblast; returns an error message on failure. */
  onSave: (backblast: Backblast) => Promise<string | void>;
  /** Throws away the draft; omitted when there's no draft to discard. */
  onDiscard?: () => void;
  userId: string;
  initialTemplates: SectionTemplate[];
  /** A date it keeps, shown but not changeable (the app tour's workout is today's). */
  fixedDate?: string;
  /** Opens Run workout from the review (a workout, offline); omitted, there's no button. */
  onRun?: () => void;
  /** A finished workout saved for later (no date): its "Save for later" switch starts on. */
  savedForLater?: boolean;
}) {
  const [backblast, setBackblast] = useState<Backblast>(
    fixedDate ? { ...initial, date: fixedDate } : initial,
  );
  const [templates, setTemplates] = useState(initialTemplates);
  // A workout saved for later has no date (or time) until it's scheduled.
  const [later, setLater] = useState(savedForLater && !fixedDate);
  const [stepIndex, setStepIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edited = useRef(false);
  const page = useRef<HTMLDivElement>(null);
  const navigated = useRef(false);
  const language = useAuth().user?.language ?? "f3";
  const { offline } = useConnection();
  // A shared backblast ends with a link to its workout, when it has a public one.
  const workoutLink = useWorkoutLink(
    mode === "backblast" ? backblast.workoutId : undefined,
  );
  // The user's region's sheet supplies AO suggestions (with locations) and PAX names; with "all F3
  // (or FiA) regions", every such region's do.
  const scope = useRegionScope();
  const scopeKey = scope?.regions.map((r) => r.id).join() ?? "";
  const sites = useLoad(scope ? () => loadSitesIn(scope.regions) : null, [
    scopeKey,
  ]);
  const roster = useLoad(scope ? () => loadRosterIn(scope.regions) : null, [
    scopeKey,
  ]);
  // An AO typed by hand, for one that isn't on the region's list.
  const [typingAo, setTypingAo] = useState(false);
  // The date the AO filled in, so picking another AO can change it but a chosen date stays.
  const autoDate = useRef<string | null>(null);
  // Likewise the time the AO filled in: picking an AO with no time on the sheet clears it.
  const autoTime = useRef<string | null>(null);
  const customAo =
    typingAo ||
    (!!backblast.ao &&
      !!sites.value &&
      !sites.value.some((s) => s.name === backblast.ao));
  const steps = useMemo(() => stepsFor(language, mode), [language, mode]);
  const lastStep = steps.length - 1;
  // What the review's Share button gives, and what copying its text gives too. A workout's notes
  // are the Q's own, so they aren't shared.
  const reviewCopyText =
    mode === "workout"
      ? formatBackblast({ ...backblast, notes: "" }, language)
      : copyText(backblast, language, workoutLink);
  const step = steps[stepIndex]!;
  // Whether the header (with the save status) has scrolled out of view.
  const header = useRef<HTMLElement>(null);
  const [pinned, setPinned] = useState(false);
  const visibleTop = useVisibleTop();
  // Measured against what's visible, so it shows with the keyboard up too (the keyboard can hide
  // the header while the browser still counts it on screen).
  useEffect(() => {
    const el = header.current;
    if (!el) return;
    const view = window.visualViewport;
    const check = () => {
      const visibleFrom = view?.offsetTop ?? 0;
      setPinned(el.getBoundingClientRect().bottom < visibleFrom);
    };
    check();
    window.addEventListener("scroll", check, { passive: true });
    view?.addEventListener("scroll", check);
    view?.addEventListener("resize", check);
    return () => {
      window.removeEventListener("scroll", check);
      view?.removeEventListener("scroll", check);
      view?.removeEventListener("resize", check);
    };
  }, []);
  const allText = useMemo(() => stepsFor(language, "workout"), [language]);
  // A backblast is written after its workout, so it can't be finished before the workout's date.
  const tooEarly =
    mode === "backblast" && !!backblast.date && backblast.date > localToday();

  // Report edits (not the initial render) so the draft can be saved.
  useEffect(() => {
    if (edited.current) onChange(backblast);
  }, [backblast, onChange]);

  // On each new page, start at the top and put the cursor in its main field (not during the app
  // tour, which opens the pages itself: on a phone the keyboard would come up on each).
  useEffect(() => {
    if (!navigated.current) return;
    window.scrollTo({ top: 0 });
    if (tourRunning()) return;
    page.current
      ?.querySelector<HTMLElement>("textarea, input:not([type=hidden])")
      ?.focus({ preventScroll: true });
  }, [stepIndex]);

  function goTo(index: number) {
    navigated.current = true;
    setError(null);
    setStepIndex(Math.max(0, Math.min(lastStep, index)));
  }

  async function save() {
    // Offline, Done keeps it as a draft (it's finished later, with a connection), so what a
    // finished one needs isn't asked for yet.
    if (offline) {
      setSaving(true);
      setError(null);
      const message = await onSave(backblast);
      if (message) {
        setError(message);
        setSaving(false);
      }
      return;
    }
    if (!isFilled(steps[0]!, backblast, later)) {
      setError(
        later
          ? `Add a title on the ${steps[0]!.title} page first.`
          : `Add a title, date and AO on the ${steps[0]!.title} page first.`,
      );
      return;
    }
    if (tooEarly) {
      setError(
        `This backblast can be finished on ${formatDate(backblast.date)}, the day of the workout.`,
      );
      return;
    }
    if (mode === "backblast" && qNames(backblast).length === 0) {
      setError("Choose the Q on the Name-o-rama page first.");
      return;
    }
    setSaving(true);
    setError(null);
    const message = await onSave(backblast);
    if (message) {
      setError(message);
      setSaving(false);
    }
  }

  const set = <K extends keyof Backblast>(key: K, value: Backblast[K]) => {
    edited.current = true;
    setBackblast((current) => ({ ...current, [key]: value }));
  };

  /** Sets the workout's thangs and the written-out Thang text that goes with them. */
  function setThangs(thangs: Thang[]) {
    edited.current = true;
    setBackblast((current) => ({
      ...current,
      thangs,
      thang: thangText(thangs),
    }));
  }

  /** Loads a saved template into a section (a workout's thangs each load their own). */
  function loadTemplate(name: TextKey, body: string) {
    set(name, body);
  }

  /** A thang's own save and load template buttons, sharing the Thang's saved templates. */
  const thangTemplates = (
    text: string,
    label: string,
    load: (body: string) => void,
  ) => (
    <SectionTemplates
      userId={userId}
      section="thang"
      label={label}
      body={text}
      templates={templates}
      onLoad={load}
      onTemplatesChange={setTemplates}
    />
  );

  /**
   * Sets the AO and, for an AO from the region's sheet, adds its location and time, and the next
   * date it meets unless the user already chose a date.
   */
  function chooseAo(ao: string) {
    set("ao", ao);
    // The AO's location (usually a park) goes in the backblast with it.
    const site = sites.value?.find((s) => s.name === ao);
    set("address", site?.address ?? "");
    if (site?.time) {
      autoTime.current = site.time;
      set("time", site.time);
    } else if (!backblast.time || backblast.time === autoTime.current) {
      autoTime.current = null;
      set("time", undefined);
    }
    const date = site?.day && nextDateOn(site.day, site.time);
    if (
      date &&
      !later &&
      (!backblast.date || backblast.date === autoDate.current)
    ) {
      autoDate.current = date;
      set("date", date);
    }
  }

  // The app tour's example workout (its date fixed to today): titled "Example Q", at the first
  // AO on the list, so the user can carry on through the tour (and change them if they like).
  const exampleTitle = useRef(false);
  const exampleAo = useRef(false);
  useEffect(() => {
    if (!fixedDate || exampleTitle.current) return;
    // Just after this render, as if typed.
    const timer = setTimeout(() => {
      exampleTitle.current = true;
      if (!backblast.title.trim()) set("title", "Example Q");
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedDate]);
  useEffect(() => {
    if (!fixedDate || exampleAo.current || !sites.value?.length) return;
    const list = sites.value;
    const timer = setTimeout(() => {
      exampleAo.current = true;
      const first = sitesByDay(list)[0]?.sites[0];
      if (!backblast.ao && first) chooseAo(first.name);
    }, 0);
    return () => clearTimeout(timer);
    // Once, when the AO list is in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedDate, sites.value]);

  const basicsFields = (
    <>
      <label className="label flex flex-col gap-1.5">
        Title
        <input
          value={backblast.title}
          onChange={(e) => set("title", e.target.value)}
          // Capitalized like a title once you're done typing it.
          onBlur={(e) => {
            const cased = titleCase(e.target.value);
            if (cased !== e.target.value) set("title", cased);
          }}
          className="input text-base"
        />
      </label>
      <label className="label flex flex-col gap-1.5">
        AO
        {sites.value?.length ? (
          <select
            value={customAo ? OTHER_AO : backblast.ao}
            onChange={(e) => {
              if (e.target.value === OTHER_AO) {
                setTypingAo(true);
                set("ao", "");
                set("address", "");
              } else {
                setTypingAo(false);
                chooseAo(e.target.value);
              }
            }}
            className="input text-base"
          >
            <option value="">Choose an AO…</option>
            {sitesByDay(sites.value).map((group) => (
              <optgroup key={group.day} label={group.day}>
                {group.sites.map((site) => (
                  <option key={site.name} value={site.name}>
                    {site.name}
                  </option>
                ))}
              </optgroup>
            ))}
            <option value={OTHER_AO}>Other…</option>
          </select>
        ) : null}
        {(customAo || !sites.value?.length) && (
          <input
            value={backblast.ao}
            onChange={(e) => set("ao", e.target.value)}
            placeholder={sites.value?.length ? "AO name" : undefined}
            className="input text-base"
          />
        )}
        {sites.error && (
          <span className="text-xs font-normal text-accent">
            {offline
              ? "The AO list isn't available offline: type the AO, or choose it once you're back online."
              : `AO list unavailable: ${sites.error}`}
          </span>
        )}
      </label>
      {/* A workout can be saved for later, with no date, and scheduled when it's going to run. */}
      {mode === "workout" && !fixedDate && (
        <label className="flex items-start gap-3 rounded-xl border border-line px-3 py-2.5 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={later}
            onChange={(e) => {
              setLater(e.target.checked);
              if (e.target.checked) {
                set("date", "");
                set("time", "");
                autoDate.current = "";
              }
            }}
            className="mt-0.5 size-4 accent-[var(--accent)]"
          />
          <span>
            <span className="font-medium text-ink">Save for later</span>
            <span className="block text-xs text-muted">
              No date yet. It waits under Saved for later until you schedule it,
              and only you see it until then.
            </span>
          </span>
        </label>
      )}
      {!later && (
        <label className="label flex flex-col gap-1.5">
          Date
          <input
            type="date"
            value={backblast.date}
            disabled={!!fixedDate}
            onChange={(e) => set("date", e.target.value)}
            className="input text-base disabled:opacity-70"
          />
          {fixedDate && (
            <span className="text-xs font-normal text-muted">
              Today, for the tutorial, so you can write its backblast next.
            </span>
          )}
        </label>
      )}
      {!later && (
        <label className="label flex flex-col gap-1.5">
          Time
          <input
            value={backblast.time ?? ""}
            onChange={(e) => set("time", e.target.value)}
            placeholder="5:15am-6:00am"
            className="input text-base"
          />
        </label>
      )}
    </>
  );

  return (
    <form
      // Enter in a single-line field moves to the next page; saving happens on the last page.
      onSubmit={(event) => {
        event.preventDefault();
        if (stepIndex < lastStep) goTo(stepIndex + 1);
        else save();
      }}
      className="card"
    >
      <header ref={header} className="flex items-start justify-between gap-4">
        <h1 className="text-lg font-semibold tracking-tight text-ink-soft">
          {heading}
        </h1>
        <span className="status shrink-0">{status}</span>
      </header>
      {/* Once the header scrolls away: the title, the save status and the page you're on. */}
      {pinned && (
        <div
          role="status"
          aria-label="Editing"
          // At the top of what's visible, keyboard up or not (see useVisibleTop).
          style={{ top: 12 + visibleTop }}
          className="fixed inset-x-3 z-30 mx-auto flex max-w-xl items-center gap-3 rounded-2xl border border-line-strong bg-surface-raised/95 px-4 py-2.5 shadow-xl backdrop-blur"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold text-ink">
              {backblast.title.trim() || heading}
            </span>
            <span className="truncate text-xs text-muted">
              Step {stepIndex + 1} of {steps.length} · {step.title}
            </span>
          </span>
          <span className="status shrink-0 text-sm">{status}</span>
        </div>
      )}

      <nav
        data-tour="editor-steps"
        aria-label={
          mode === "workout" ? "Workout sections" : "Backblast sections"
        }
        className="flex flex-col gap-2"
      >
        <div className="flex gap-1">
          {steps.map((s, index) => (
            <button
              key={s.title}
              type="button"
              aria-label={`Go to ${s.title}`}
              // Which page, whatever its title (the app tour opens pages by this).
              data-step={s.kind === "text" ? s.name : s.kind}
              aria-current={index === stepIndex ? "step" : undefined}
              onClick={() => goTo(index)}
              className="group relative flex-1 py-2"
            >
              <span
                className={`block h-1.5 rounded-full transition-colors ${
                  index === stepIndex
                    ? "bg-accent shadow-[0_0_8px_var(--color-accent)]"
                    : isFilled(s, backblast, later)
                      ? "bg-ink-soft/60 group-hover:bg-ink-soft"
                      : "bg-line-strong group-hover:bg-muted"
                }`}
              />
              {/* Step name on hover or keyboard focus; kept inside the card at the ends. */}
              <span
                aria-hidden
                className={`pointer-events-none absolute bottom-full z-10 mb-1 rounded-lg border border-line-strong bg-surface-raised px-2 py-1 text-xs font-medium whitespace-nowrap text-ink opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 ${
                  index === 0
                    ? "left-0"
                    : index === steps.length - 1
                      ? "right-0"
                      : "left-1/2 -translate-x-1/2"
                }`}
              >
                {s.title}
              </span>
            </button>
          ))}
        </div>
        <p className="font-mono text-xs text-muted">
          Step {stepIndex + 1} of {steps.length}
          <span className="text-ink-soft"> · {step.title}</span>
        </p>
      </nav>

      <div
        ref={page}
        data-tour="editor-page"
        className="panel flex min-h-[55vh] flex-col gap-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <h2 className="min-w-0 flex-1 text-2xl font-semibold tracking-tight text-ink">
            {step.title}
            {step.kind === "text" && step.optional && (
              <span className="ml-2 align-middle text-sm font-normal text-muted">
                (Optional)
              </span>
            )}
          </h2>
          {step.kind === "text" &&
            mode === "workout" &&
            step.name === "warmup" && (
              // The exercise and routine library, top right beside the templates. (Each thang
              // has its own, on The Thang.)
              <LibraryButton
                onAdd={(text) =>
                  set("warmup", appendText(backblast.warmup, text))
                }
              />
            )}
          {/* The Thang's templates are on each thang, in a workout. */}
          {step.kind === "text" &&
            !step.noTemplates &&
            !(mode === "workout" && step.name === "thang") && (
              <SectionTemplates
                userId={userId}
                section={step.name}
                label={step.title}
                body={backblast[step.name] ?? ""}
                templates={templates}
                builtIns={step.builtIns}
                onLoad={(body) => loadTemplate(step.name, body)}
                onTemplatesChange={setTemplates}
              />
            )}
        </div>
        {step.kind === "attendance" && (
          <p className="-mt-2 text-sm text-ink-soft">
            Count-o-rama{" "}
            <span className="ml-1 font-mono text-lg text-ink">
              {paxCount(backblast)}
            </span>
          </p>
        )}
        {step.kind !== "text" && (
          <p className="text-sm text-muted">{step.hint}</p>
        )}

        {step.kind === "basics" && (
          <div className="flex flex-col gap-4">{basicsFields}</div>
        )}

        {step.kind === "workout" && (
          <div className="flex flex-col gap-4">
            {backblast.workoutId && (
              // One and the same: Rocket keeps the workout and its backblast alike.
              <p className="rounded-xl border border-line px-3 py-2 text-sm text-ink-soft">
                Shared with its workout: a change here is made to the workout
                too, and the other way round.
              </p>
            )}
            {basicsFields}
            <ConditionsField
              value={backblast.weather ?? ""}
              onChange={(weather) => set("weather", weather)}
              address={backblast.address}
              date={backblast.date}
              time={backblast.time}
            />
            {WORKOUT_TEXT.filter(
              (name) => name !== "cooldown" || termsFor(language).cooldown,
            ).map((name) =>
              name === "thang" ? (
                <div key={name} className="flex flex-col gap-1.5">
                  <span className="label">{textTitle(allText, name)}</span>
                  <ThangsInput
                    value={
                      backblast.thangs ?? [{ text: backblast.thang ?? "" }]
                    }
                    onChange={setThangs}
                    placeholder="The actual workout"
                    minBoxHeight={320}
                    templates={thangTemplates}
                  />
                </div>
              ) : (
                <label key={name} className="label flex flex-col gap-1.5">
                  {textTitle(allText, name)}
                  <textarea
                    value={backblast[name] ?? ""}
                    onChange={(e) => set(name, e.target.value)}
                    // Room to write: Introduction and Warm-o-rama run long.
                    className={`input resize-y text-base leading-relaxed ${
                      name === "wordsOfWisdom" ? "min-h-56" : "min-h-80"
                    }`}
                  />
                </label>
              ),
            )}
          </div>
        )}

        {step.kind === "text" &&
          mode === "workout" &&
          step.name === "thang" && (
            <ThangsInput
              value={backblast.thangs ?? [{ text: backblast.thang ?? "" }]}
              onChange={setThangs}
              placeholder={step.hint}
              templates={thangTemplates}
            />
          )}

        {step.kind === "text" &&
          !(mode === "workout" && step.name === "thang") && (
            <textarea
              key={step.name}
              aria-label={step.title}
              placeholder={step.hint}
              value={backblast[step.name] ?? ""}
              onChange={(e) => set(step.name, e.target.value)}
              className="input min-h-[40vh] flex-1 resize-y text-base leading-relaxed"
            />
          )}

        {step.kind === "attendance" && (
          <>
            <QPicker
              // Every row, including blank ones just added.
              value={backblast.q.split(",").map((name) => name.trim())}
              onChange={(qs) => set("q", joinQs(qs))}
              roster={roster.value}
            />
            {scope && (
              <Regulars
                regions={scope.regions}
                ao={backblast.ao}
                qs={qNames(backblast)}
                attendees={backblast.attendees}
                onAdd={(names) =>
                  set("attendees", [
                    // Fill an empty row first, then add the rest.
                    ...backblast.attendees.filter((a) => a.name.trim()),
                    ...names.map(attendeeFromName),
                  ])
                }
              />
            )}
            <AttendanceInput
              value={backblast.attendees}
              onChange={(a) => set("attendees", a)}
              suggestions={roster.value}
            />
          </>
        )}

        {step.kind === "review" && (
          <>
            {tooEarly && (
              <p className="rounded-xl border border-line px-3 py-2 text-sm text-ink-soft">
                You can finish this backblast on{" "}
                <span className="text-ink">{formatDate(backblast.date)}</span>,
                the day of the workout. It&apos;s saved as a draft until then.
              </p>
            )}
            <ul className="flex flex-wrap gap-2">
              {steps.slice(0, lastStep).map((s, index) => {
                const filled = isFilled(s, backblast, later);
                return (
                  <li key={s.title}>
                    <button
                      type="button"
                      onClick={() => goTo(index)}
                      className="flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-sm whitespace-nowrap transition-colors hover:bg-hover"
                    >
                      <span
                        className={`size-2 shrink-0 rounded-full ${filled ? "bg-accent" : "bg-line-strong"}`}
                      />
                      <span className={filled ? "text-ink" : "text-muted"}>
                        {s.title}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {backblastParts(backblast, language).map((part) => (
              <section
                key={part.title}
                className="overflow-hidden rounded-xl border border-line"
              >
                <h3 className="border-b border-line bg-hover px-4 py-2 text-xs font-semibold tracking-wider text-accent uppercase">
                  {part.title}
                </h3>
                <ProtectedText
                  copyText={reviewCopyText}
                  className="overflow-x-auto p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap text-ink-soft"
                >
                  {part.text}
                </ProtectedText>
              </section>
            ))}
          </>
        )}
      </div>

      {error && (
        <p className="text-sm text-accent">
          {error}{" "}
          {error.includes(steps[0]!.title) && (
            <button type="button" onClick={() => goTo(0)} className="underline">
              Go to {steps[0]!.title}
            </button>
          )}
        </p>
      )}

      <div
        className={`grid gap-3 ${stepIndex === 0 ? "grid-cols-1" : "grid-cols-[auto_1fr]"}`}
      >
        {stepIndex > 0 && (
          <button
            type="button"
            onClick={() => goTo(stepIndex - 1)}
            className="btn gap-2 px-4 text-base whitespace-nowrap"
          >
            ← Previous
          </button>
        )}
        {stepIndex < lastStep ? (
          <button
            type="submit"
            className="btn gap-2 px-4 text-base whitespace-nowrap"
          >
            Next →
          </button>
        ) : (
          <button
            type="submit"
            data-tour="editor-save"
            disabled={saving || (tooEarly && !offline)}
            className="btn gap-2 px-4 text-base whitespace-nowrap disabled:opacity-50"
          >
            <ArrowIcon />
            {saving ? "Saving…" : saveLabel}
          </button>
        )}
      </div>
      {stepIndex === lastStep && onRun && (
        // Offline it can't be finished yet, but it can be run straight from here.
        <button type="button" onClick={onRun} className="btn w-full">
          <PlayIcon />
          Run workout
        </button>
      )}
      {stepIndex < lastStep && (
        <button
          type="button"
          onClick={() => goTo(lastStep)}
          data-tour="editor-skip"
          className="link -mt-2 inline-flex items-center gap-1.5 self-center"
        >
          Skip to review
          <SkipIcon />
        </button>
      )}
      {onDiscard && (
        <button
          type="button"
          onClick={() => {
            if (confirm("Discard this draft? This can't be undone."))
              onDiscard();
          }}
          className="link -mt-2 inline-flex items-center gap-1.5 self-center hover:text-accent"
        >
          <TrashIcon />
          Discard draft
        </button>
      )}
    </form>
  );
}

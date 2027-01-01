"use client";

import { inTermsOf, termsFor } from "@rocket/core";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth, type CurrentUser } from "./auth-provider";
import { DEVICE_SETUP_DONE_EVENT, deviceSetupFinished } from "./device-setup";

/**
 * The app tour, in parts: each spotlights one part of a page at a time, and shows the first time
 * the user comes to what it covers. Home's starts once per account (after the device setup) and
 * says the others will follow; the rest start on their own the first time the user writes a
 * workout or a backblast, opens a finished one, or opens Discover, the Exicon, PAX or a PAX's
 * profile. Settings → Tutorial shows them all again.
 */

interface Step {
  /** The page the step is on (the tour goes there first); none to stay where the last step left. */
  route?: string;
  /** The `data-tour` name of what to spotlight; none for a card in the middle of the screen. */
  target?: string;
  title: string;
  body: string;
  /** Run before looking for the target, e.g. to open a page of the workout form. */
  before?: () => void;
  /** Leave the step out when its target isn't on the page (e.g. a Home section that's hidden). */
  optional?: boolean;
  /** The user fills in what's spotlighted: the page stays usable around the tour's card. */
  interactive?: boolean;
  /** Run when Next on the part's last step ends it (e.g. back to the form's first page). */
  after?: () => void;
}

/** One part of the tour: where it shows, what starts it, and its steps. */
interface Part {
  /** Kept in the account's `tutorial_seen` once it's been seen or skipped. */
  id: string;
  /** What it covers, as Settings → Tutorial lists it. */
  label: string;
  /** The pages it belongs on (without a trailing slash). */
  pages: string[];
  /** The `data-tour` name that starts it once it's on screen (a form, say, not its picker). */
  trigger: string;
  steps: Step[];
  /** A page that means the user finished what the part covers, if they go there part-way. */
  finishedAt?: string;
}

const TOUR_EVENT = "rocket-tour";
const TOUR_SEEN_EVENT = "rocket-tour-seen";
/** Asks the PAX page to show tiles down to the PAX the tour opens (it may be far down the list). */
export const TOUR_SHOW_PAX_EVENT = "rocket-tour-show-pax";

/** Shows the whole tour again from the start, beginning with Home's part (from Settings). */
export function startTour() {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

/** Tells the tour which parts now count as seen (Settings → Tutorial's switches). */
export function setTourSeen(ids: string[]) {
  window.dispatchEvent(new CustomEvent(TOUR_SEEN_EVENT, { detail: ids }));
}

/** Whether the tour is running (notices wait, so they don't cover it). */
export function tourRunning(): boolean {
  return document.documentElement.dataset.tour === "on";
}

const find = (target: string) =>
  document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
const shown = (target: string) => {
  const el = find(target);
  return !!el && el.getBoundingClientRect().height > 0;
};
const click = (selector: string) => () =>
  document.querySelector<HTMLElement>(selector)?.click();
/** Opens a page of the workout or backblast form. */
const openPage = (name: string) => click(`[data-step="${name}"]`);

/** The page a path is, without a trailing slash. */
const pageOf = (path: string) => path.replace(/\/$/, "") || "/";

const HOME: Part = {
  id: "home",
  label: "Home",
  pages: ["/"],
  trigger: "menu",
  steps: [
    {
      route: "/",
      title: "Welcome to Rocket",
      body: "A quick look at Home. Skip it any time.",
    },
    {
      route: "/",
      target: "home-stats",
      title: "Your stats",
      body: "The likes and reuses other PAX have given your workouts, added up.",
    },
    {
      route: "/",
      target: "home-totals",
      optional: true,
      title: "Posts and Qs",
      body: "Your posts and Qs, from your region's sheet. Choose your region in Settings if it's not set.",
    },
    {
      route: "/",
      target: "home-today-s-workouts",
      optional: true,
      title: "Today's workouts",
      body: "Your workouts for today. Tap one to run it at the AO.",
    },
    {
      route: "/",
      target: "home-your-drafts",
      optional: true,
      title: "Your drafts",
      body: "Workouts and backblasts you've started. Everything saves as you type, so you can pick up where you left off.",
    },
    {
      route: "/",
      target: "home-future-workouts",
      optional: true,
      title: "Future workouts",
      body: "Workouts you've planned for after today. Other PAX see them once they've ended, or sooner if you send them the link.",
    },
    {
      route: "/",
      target: "home-trending-workouts",
      optional: true,
      title: "Trending workouts",
      body: "Workouts other PAX are liking and reusing lately. Tap one to look, like it or reuse it.",
    },
    {
      route: "/",
      target: "home-recent-workouts",
      optional: true,
      title: "Recent workouts",
      body: "Your latest workouts. Once one has happened, a Needs backblast badge says it's time to write it up.",
    },
    {
      route: "/",
      target: "home-recent-backblasts",
      optional: true,
      title: "Recent backblasts",
      body: "Your latest backblasts. Choose which sections Home shows in Settings → Home screen.",
    },
    {
      route: "/",
      target: "home-new-workout",
      title: "Write a workout",
      body: "New workout starts one, page by page. It stays at the bottom of the screen as you scroll Home.",
    },
    {
      route: "/",
      target: "menu",
      title: "More as you go",
      body: "Everything else is in the menu. The first time you use something new (writing a workout or backblast, Discover, the Exicon, PAX), a short tour of it shows. See them again any time from Settings → Tutorial.",
    },
  ],
};

const WORKOUT_FORM: Part = {
  id: "workout-form",
  label: "Writing a workout",
  pages: ["/workouts/new", "/workouts/edit"],
  trigger: "editor-steps",
  finishedAt: "/workout",
  steps: [
    {
      target: "editor-steps",
      title: "A workout, page by page",
      body: "Basics, Introduction, Warm-o-rama, The Thang, Notes, Announcements, Words of Wisdom, then Review. It saves as you type. The tour opens each page for you.",
    },
    {
      target: "editor-page",
      before: openPage("basics"),
      interactive: true,
      title: "Basics",
      body: "Its title, AO (which fills in the address and time) and date. Save for later keeps it with no date until you schedule it. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("introduction"),
      interactive: true,
      title: "Introduction",
      body: "What you say to open. Templates loads the standard one; star a template to fill it in on every new workout. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("warmup"),
      interactive: true,
      title: "Warm-up",
      body: "The warm-up exercises. The Exicon button adds them from F3's and FiA's lists. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("thang"),
      interactive: true,
      title: "The Thang",
      body: "The workout itself. Add each thang, with a timer if you like (Countdown, Stopwatch, AMRAP, Tabata or EMOM), a song, and exercises from the Exicon. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("notes"),
      interactive: true,
      title: "Notes",
      body: "Notes for you as the Q only. They're never shown to anyone or copied. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("announcements"),
      interactive: true,
      title: "Announcements",
      body: "Anything beyond the site Q's usual announcements. Optional, and shared with its backblast. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("wordsOfWisdom"),
      interactive: true,
      title: "Words of wisdom",
      body: "Something to leave the PAX with. Then tap Next.",
    },
    {
      target: "editor-save",
      before: openPage("review"),
      interactive: true,
      // Back to Basics to write it: the tour doesn't finish the workout for you.
      after: openPage("basics"),
      title: "Review and Done",
      body: "Check it over here (tap a section to change it), and tap Done once it's ready. That's the tour: Next takes you back to Basics to write your workout.",
    },
  ],
};

const WORKOUT: Part = {
  id: "workout",
  label: "A workout's page",
  pages: ["/workout"],
  trigger: "workout-share",
  steps: [
    {
      target: "workout-share",
      title: "A workout",
      body: "Run workout takes you through it at the AO, with its timers and music. Copy or Share it to Band or Slack. On your own, Public / Private chooses who sees it.",
    },
    {
      target: "backblast-not-yet",
      optional: true,
      title: "Its backblast",
      body: "This workout is after today, so its backblast comes once it has happened: tap Create backblast here then.",
    },
    {
      target: "create-backblast",
      optional: true,
      title: "Write its backblast",
      body: "After the workout, Create backblast starts its backblast with the workout copied in.",
    },
  ],
};

const BACKBLAST_FORM: Part = {
  id: "backblast-form",
  label: "Writing a backblast",
  pages: ["/backblasts/new", "/backblasts/edit"],
  trigger: "editor-steps",
  finishedAt: "/backblast",
  steps: [
    {
      target: "editor-steps",
      title: "A backblast, page by page",
      body: "Workout, Notes, Name-o-rama, Announcements, Coffeeteria, then Review. It saves as you type, too.",
    },
    {
      target: "editor-page",
      before: openPage("workout"),
      interactive: true,
      title: "The workout",
      body: "Copied from your workout. Tap Edit to change anything that went differently; Rocket asks at the end whether to update the workout too. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("notes"),
      interactive: true,
      title: "Notes",
      body: "Anything else about how it went. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("attendance"),
      interactive: true,
      title: "Name-o-rama",
      body: "The Q and every PAX who posted, with suggestions from your region's roster and the AO's regulars. Mark FNGs with who invited them. Naming an FNG? The PAX page shows names already taken. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("announcements"),
      interactive: true,
      title: "Announcements",
      body: "Anything beyond the site Q's usual announcements, the same as its workout's. Optional. Then tap Next.",
    },
    {
      target: "editor-page",
      before: openPage("secondF"),
      interactive: true,
      title: "Coffeeteria",
      body: "Where the PAX went after, usually coffee. Then tap Next.",
    },
    {
      target: "editor-save",
      before: openPage("review"),
      interactive: true,
      // Back to the workout's page to write it: the tour doesn't finish the backblast for you.
      after: openPage("workout"),
      title: "Review and Done",
      body: "Check it over here (tap a section to change it), and tap Done once it's ready. That's the tour: Next takes you back to the first page to write your backblast.",
    },
  ],
};

const BACKBLAST: Part = {
  id: "backblast",
  label: "A backblast's page",
  pages: ["/backblast"],
  trigger: "backblast-share",
  steps: [
    {
      target: "backblast-share",
      title: "Share it",
      body: "Copy or Share the backblast to Band or Slack. On your own, Edit changes it later.",
    },
  ],
};

const DISCOVER: Part = {
  id: "discover",
  label: "Discover",
  pages: ["/discover"],
  trigger: "source-chips",
  steps: [
    {
      target: "source-chips",
      title: "Discover",
      body: "Public workouts from other Qs. From chooses F3's, FiA's or both.",
    },
    {
      target: "discover-include",
      optional: true,
      title: "Your own, too",
      body: "Tick this to see how your workouts rank alongside everyone's.",
    },
    {
      target: "discover-group",
      optional: true,
      title: "Rows to browse",
      body: "Trending, newest, most liked, most reused, at your region's AOs, and the ones you've liked. Like a workout with the heart, or open it and Reuse it to make it your own.",
    },
  ],
};

const EXICON: Part = {
  id: "exicon",
  label: "The Exicon",
  pages: ["/exicon"],
  trigger: "exicon-search",
  steps: [
    {
      target: "exicon-search",
      title: "The Exicon",
      body: "Exercises and routines from F3's and FiA's Exicons and your region's own. Search by name or description.",
    },
    {
      target: "source-chips",
      optional: true,
      title: "Narrow it down",
      body: "Choose the sources and tags, open an entry to read it, and copy it. While writing a workout, the Exicon button adds an entry straight in.",
    },
  ],
};

const PAX: Part = {
  id: "pax",
  label: "PAX",
  pages: ["/pax"],
  trigger: "pax-search",
  steps: [
    {
      target: "pax-search",
      title: "PAX",
      body: "Everyone on your region's roster. Naming an FNG? Search here first to see whether the name's already taken.",
    },
    {
      target: "pax-filters",
      optional: true,
      title: "Regions and Rocket",
      body: "Choose which regions to list, and tick Only PAX on Rocket to see who's signed up.",
    },
    {
      target: "pax-tile",
      before: () => window.dispatchEvent(new Event(TOUR_SHOW_PAX_EVENT)),
      optional: true,
      title: "Each PAX",
      body: "Their regions, posts and Qs, and the likes and reuses their workouts have had. Tap one for their profile.",
    },
  ],
};

const PROFILE: Part = {
  id: "profile",
  label: "A PAX's profile",
  pages: ["/pax/profile"],
  trigger: "profile-header",
  steps: [
    {
      target: "profile-header",
      title: "A PAX's profile",
      body: "Whether they're on Rocket yet, top right.",
    },
    {
      target: "profile-stats",
      optional: true,
      title: "Their stats",
      body: "Posts, Qs, likes and reuses, and their posts and Qs in each region.",
    },
    {
      target: "profile-section",
      optional: true,
      title: "Their workouts and backblasts",
      body: "What's trending, and every public workout and backblast they've written.",
    },
  ],
};

const PARTS = [
  HOME,
  WORKOUT_FORM,
  WORKOUT,
  BACKBLAST_FORM,
  BACKBLAST,
  DISCOVER,
  EXICON,
  PAX,
  PROFILE,
];

/** Every part of the tour, for Settings → Tutorial. */
export const TOUR_PARTS = PARTS.map(({ id, label }) => ({ id, label }));

/** The parts an account has seen: all of them if it finished the one-piece tour before. */
export function tourPartsSeen(
  user: Pick<CurrentUser, "tutorialSeen" | "tutorialDone">,
): string[] {
  return user.tutorialSeen ?? (user.tutorialDone ? PARTS.map((p) => p.id) : []);
}

/**
 * FiA's workout form: its Cooldown page after The Thang, and Words of Wisdom before
 * Announcements, as FiA's form has them (see `cooldown` and `cotFirst` in @rocket/core).
 */
const WORKOUT_FORM_COT_FIRST: Part = (() => {
  const steps = WORKOUT_FORM.steps.map((step) =>
    step.target === "editor-steps"
      ? {
          ...step,
          body: step.body
            .replace("The Thang, Notes,", "The Thang, Cooldown, Notes,")
            .replace(
              "Announcements, Words of Wisdom",
              "Words of Wisdom, Announcements",
            ),
        }
      : step,
  );
  const at = (title: string) => steps.findIndex((step) => step.title === title);
  const announcements = at("Announcements");
  const wisdom = at("Words of wisdom");
  if (announcements >= 0 && wisdom >= 0)
    [steps[announcements], steps[wisdom]] = [
      steps[wisdom]!,
      steps[announcements]!,
    ];
  const thang = at("The Thang");
  if (thang >= 0)
    steps.splice(thang + 1, 0, {
      target: "editor-page",
      before: openPage("cooldown"),
      interactive: true,
      title: "Cooldown",
      body: "Stretches and a cool-down to finish. Optional. Then tap Next.",
    });
  return { ...WORKOUT_FORM, steps };
})();

/** How long to wait for a step's target after a page opens (pages load their data first). */
const WAIT_MS = 4000;
/** How long to look on a page that's already loaded before leaving an optional step out. */
const SETTLED_MS = 700;
const PAD = 6;

const NO_STEPS: Step[] = [];

export function AppTour() {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [part, setPart] = useState<Part | null>(null);
  const running = part !== null;
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [ready, setReady] = useState(false);
  // Steps left out because what they point to isn't on screen, so the count has no gaps.
  const [skipped, setSkipped] = useState<number[]>([]);
  const direction = useRef<1 | -1>(1);
  // When the current page opened, so targets get time to load on a new page but not after.
  const arrived = useRef({ path: "", at: 0 });
  // The parts seen this visit (ahead of the account catching up), or null for the account's.
  const seenNow = useRef<Set<string> | null>(null);
  // Parts started this visit, so one left part-way doesn't start again until the next visit.
  const started = useRef(new Set<string>());

  const cotFirst = termsFor(user?.language).cotFirst;
  const partFor = useCallback(
    (p: Part) => (p === WORKOUT_FORM && cotFirst ? WORKOUT_FORM_COT_FIRST : p),
    [cotFirst],
  );
  const steps = part?.steps ?? NO_STEPS;
  const step = running ? steps[index] : undefined;

  /** Whether this account has seen a part (or switched it off in Settings). */
  const seen = useCallback(
    (id: string) =>
      seenNow.current
        ? seenNow.current.has(id)
        : !!user && tourPartsSeen(user).includes(id),
    [user],
  );

  /** Shows another step: hidden until its page is there and its target found. */
  const moveTo = useCallback((next: number) => {
    setReady(false);
    setRect(null);
    setIndex(next);
  }, []);

  const begin = useCallback(
    (next: Part) => {
      started.current.add(next.id);
      direction.current = 1;
      setSkipped([]);
      moveTo(0);
      setPart(partFor(next));
    },
    [moveTo, partFor],
  );

  /** Ends the part; `done` (finished or skipped) keeps it from showing again. */
  const end = useCallback(
    (done: boolean) => {
      if (part && done) {
        const list = new Set(
          seenNow.current ?? PARTS.filter((p) => seen(p.id)).map((p) => p.id),
        );
        list.add(part.id);
        seenNow.current = list;
        createClient()
          .auth.updateUser({ data: { tutorial_seen: [...list] } })
          .then(() => {});
      }
      setPart(null);
      setRect(null);
    },
    [part, seen],
  );
  const finish = useCallback(() => end(true), [end]);

  // Let the rest of the app know, so its notices wait.
  useEffect(() => {
    document.documentElement.dataset.tour = running ? "on" : "off";
  }, [running]);

  // Settings → Tutorial: every part shows again, starting with Home's now.
  useEffect(() => {
    const again = () => {
      seenNow.current = new Set();
      started.current = new Set();
      begin(HOME);
    };
    window.addEventListener(TOUR_EVENT, again);
    return () => window.removeEventListener(TOUR_EVENT, again);
  }, [begin]);

  // Settings → Tutorial's switches: a part switched on can start again this visit.
  useEffect(() => {
    const set = (event: Event) => {
      const ids = (event as CustomEvent<string[]>).detail;
      seenNow.current = new Set(ids);
      started.current = new Set(ids);
    };
    window.addEventListener(TOUR_SEEN_EVENT, set);
    return () => window.removeEventListener(TOUR_SEEN_EVENT, set);
  }, []);

  // Each part the first time its page shows what it covers (after this device's setup).
  useEffect(() => {
    if (!user || user.needsProfile || running) return;
    const here = pageOf(pathname);
    const waiting = PARTS.filter(
      (p) =>
        p.pages.includes(here) && !seen(p.id) && !started.current.has(p.id),
    );
    if (!waiting.length) return;
    const look = () => {
      if (!deviceSetupFinished()) return;
      const next = waiting.find((p) => shown(p.trigger));
      if (next) begin(next);
    };
    // A moment after the page opens, so it has loaded (and Home's device setup is done).
    const first = setTimeout(look, 1500);
    const timer = setInterval(look, 1000);
    window.addEventListener(DEVICE_SETUP_DONE_EVENT, look);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener(DEVICE_SETUP_DONE_EVENT, look);
    };
  }, [user, running, begin, pathname, seen]);

  // Go to the step's page, run its action, then find what it spotlights.
  useEffect(() => {
    if (!step || !part) return;
    let cancelled = false;
    const page = pageOf(pathname);
    if (step.route && page !== step.route) {
      router.push(step.route);
      return;
    }
    // The user went somewhere else part-way: done if they finished the form themselves (tapped
    // its Done early), or else this part waits for next time.
    if (!step.route && !part.pages.includes(page)) {
      const timer = setTimeout(() => end(part.finishedAt === page), 0);
      return () => clearTimeout(timer);
    }
    if (arrived.current.path !== pathname)
      arrived.current = { path: pathname, at: Date.now() };
    const deadline = Math.max(
      arrived.current.at + WAIT_MS,
      Date.now() + SETTLED_MS,
    );
    const look = () => {
      if (cancelled) return;
      if (!step.target) return setReady(true);
      const el = find(step.target);
      if (el && el.getBoundingClientRect().height > 0) {
        setSkipped((list) => list.filter((i) => i !== index));
        if (step.interactive) {
          // Its top in view, below the bar pinned to the top while a form is scrolled.
          const top = el.getBoundingClientRect().top + window.scrollY - 80;
          window.scrollTo({ top: Math.max(0, top) });
        } else el.scrollIntoView({ block: "center", behavior: "smooth" });
        setReady(true);
        return;
      }
      if (Date.now() < deadline) return void setTimeout(look, 150);
      // Not on this page: leave optional steps out, and show the others without a spotlight.
      if (step.optional) {
        const next = index + direction.current;
        setSkipped((list) => [...new Set([...list, index])]);
        if (next < 0 || next >= steps.length) finish();
        else moveTo(next);
      } else setReady(true);
    };
    // Run the step's action, then let it (and any page change it makes) happen first.
    step.before?.();
    const timer = setTimeout(look, step.before ? 400 : 50);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, part, index, pathname, router, steps, finish, end, moveTo]);

  // Keep the spotlight on its target as the page scrolls or settles.
  useEffect(() => {
    if (!ready || !step?.target) return;
    const measure = () => {
      const el = find(step.target!);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    const timer = setInterval(measure, 150);
    window.addEventListener("resize", measure);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", measure);
    };
  }, [ready, step]);

  if (!running || !step || !ready) return null;

  const go = (by: 1 | -1) => {
    direction.current = by;
    const next = index + by;
    if (next >= steps.length) {
      finish();
      step.after?.();
      if (step.after) window.scrollTo({ top: 0 });
      return;
    }
    if (next >= 0) moveTo(next);
  };
  const interactive = step.interactive === true;
  // Another dialog over the page (asking whether to update the workout, say): out of its way.
  const otherDialog =
    interactive &&
    document.querySelector(
      '[role="dialog"][aria-modal="true"]:not([data-app-tour])',
    );
  if (otherDialog) return null;
  // The card sits on the half of the screen away from what's spotlighted; while filling in a
  // page, at the bottom, out of the way of the page's top.
  // The last step of a form's tour, pointing at the page's own Done: at the top, clear of it.
  const cardAtTop =
    !!step.after ||
    (!interactive &&
      rect !== null &&
      rect.top + rect.height / 2 > window.innerHeight / 2);
  const canGoBack =
    index > 0 && steps.slice(0, index).some((_, i) => !skipped.includes(i));

  return (
    <div
      data-app-tour
      className={`fixed inset-0 z-[60] ${interactive ? "pointer-events-none" : ""}`}
      role="dialog"
      // While filling in a page, the page stays usable around the card.
      aria-modal={!interactive}
      aria-labelledby="tour-title"
    >
      {rect ? (
        <div
          className="pointer-events-none fixed rounded-2xl border-2 border-accent transition-all duration-200"
          style={{
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            boxShadow: `0 0 0 9999px rgba(0, 0, 0, ${interactive ? 0.4 : 0.62})`,
          }}
        />
      ) : (
        <div className="fixed inset-0 bg-black/60" />
      )}
      <div
        className={`pointer-events-auto fixed inset-x-3 mx-auto flex max-w-md flex-col rounded-3xl border border-line-strong bg-surface-raised shadow-2xl ${
          interactive ? "gap-2 p-4" : "gap-3 p-5"
        } ${
          rect === null
            ? "top-1/2 -translate-y-1/2"
            : cardAtTop
              ? "top-4"
              : "bottom-4"
        }`}
      >
        <span className="font-mono text-xs text-muted">
          Tour · {index + 1 - skipped.filter((i) => i < index).length} of{" "}
          {steps.length - skipped.length}
        </span>
        <h2
          id="tour-title"
          className={`font-semibold text-ink ${interactive ? "text-base" : "text-lg"}`}
        >
          {step.title}
        </h2>
        <p className="text-sm text-ink-soft">
          {inTermsOf(step.body, user?.language)}
        </p>
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={finish} className="link text-sm">
            Skip
          </button>
          <span className="flex gap-2">
            {canGoBack && (
              <button
                type="button"
                onClick={() => go(-1)}
                className="rounded-full border border-line px-4 py-1.5 text-sm text-ink-soft transition hover:border-line-strong"
              >
                Back
              </button>
            )}
            {
              <button
                type="button"
                // Not while filling in a page: the cursor stays in its field.
                autoFocus={!interactive}
                onClick={() => go(1)}
                className="rounded-full border border-accent/60 bg-accent-soft px-5 py-1.5 text-sm font-medium text-ink transition hover:border-accent"
              >
                {index === steps.length - 1 && !step.after ? "Done" : "Next"}
              </button>
            }
          </span>
        </div>
      </div>
    </div>
  );
}

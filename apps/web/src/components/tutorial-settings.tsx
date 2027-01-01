"use client";

import { inTermsOf } from "@rocket/core";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { setTourSeen, startTour, TOUR_PARTS, tourPartsSeen } from "./app-tour";
import type { CurrentUser } from "./auth-provider";
import { Switch } from "./switch";

/**
 * A switch for each part of the tutorial, and one for them all. On, the part shows the next time
 * its page opens; it goes off by itself once it's been seen or skipped (so a switch is simply
 * "not in the account's `tutorial_seen`").
 */
export function TutorialSettings({ user }: { user: CurrentUser }) {
  const [seen, setSeen] = useState(() => tourPartsSeen(user));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allOn = TOUR_PARTS.every((part) => !seen.includes(part.id));

  /** Saves the parts that count as seen; whether it worked. */
  async function save(next: string[]): Promise<boolean> {
    const before = seen;
    setSeen(next);
    setSaving(true);
    setError(null);
    const { error } = await createClient().auth.updateUser({
      data: { tutorial_seen: next },
    });
    setSaving(false);
    if (error) {
      setSeen(before);
      setError(error.message);
      return false;
    }
    setTourSeen(next);
    return true;
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-3 border-b border-line pt-1.5 pb-3">
          <span className="text-sm font-medium text-ink">All parts</span>
          <Switch
            label="All parts"
            on={allOn}
            disabled={saving}
            onToggle={(on) => save(on ? [] : TOUR_PARTS.map((part) => part.id))}
          />
        </div>
        {TOUR_PARTS.map(({ id, label }) => {
          const shown = inTermsOf(label, user.language);
          return (
            <div
              key={id}
              className="flex items-center justify-between gap-3 py-1.5"
            >
              <span className="text-sm text-ink">{shown}</span>
              <Switch
                label={shown}
                on={!seen.includes(id)}
                disabled={saving}
                onToggle={(on) =>
                  save(on ? seen.filter((s) => s !== id) : [...seen, id])
                }
              />
            </div>
          );
        })}
        {error && <p className="text-sm text-accent">{error}</p>}
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          if (await save([])) startTour();
        }}
        className="self-start rounded-full border border-line-strong px-4 py-2 text-sm font-medium text-ink transition hover:border-accent/60 disabled:opacity-50"
      >
        Show the tutorial again
      </button>
    </>
  );
}

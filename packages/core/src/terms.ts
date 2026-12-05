/** Which organization's vocabulary the app uses. */
export type Language = "f3" | "fia";

export const LANGUAGES: { value: Language; label: string }[] = [
  { value: "f3", label: "F3" },
  { value: "fia", label: "FiA" },
];

export interface Terms {
  /** The organization's name, e.g. in "F3 name". */
  org: string;
  /** One gathering to work out: an F3 "beatdown", a FiA "workout". */
  beatdown: string;
  warmup: string;
  thang: string;
  /** The backblast's coffee section: F3's Coffeeteria, FiA's CoFiA. */
  secondF: string;
  /** The closing thoughts section: F3's Words of Wisdom, FiA's CoT. */
  wordsOfWisdom: string;
  /**
   * Running someone else's workout as your own: F3's Reuse, FiA's 🫧x2. Its forms: the button
   * ("Reuse"), one in a sentence ("reuse"), more than one ("reuses", or as a heading "Reuses"), and
   * done ("reused").
   */
  reuse: {
    title: string;
    one: string;
    many: string;
    manyTitle: string;
    done: string;
  };
  /**
   * Whether the closing words (F3's Words of Wisdom, FiA's CoT) come before Announcements, in the
   * forms, the copied text and Run workout. FiA closes with CoT first; F3 with Announcements.
   */
  cotFirst: boolean;
  /** Whether the forms have a Cooldown page after the workout: FiA's do, F3's don't. */
  cooldown: boolean;
}

const TERMS: Record<Language, Terms> = {
  f3: {
    org: "F3",
    beatdown: "beatdown",
    warmup: "Warm-o-rama",
    thang: "The Thang",
    secondF: "Coffeeteria",
    wordsOfWisdom: "Words of Wisdom",
    reuse: {
      title: "Reuse",
      one: "reuse",
      many: "reuses",
      manyTitle: "Reuses",
      done: "reused",
    },
    cotFirst: false,
    cooldown: false,
  },
  fia: {
    org: "FiA",
    beatdown: "workout",
    warmup: "Warm-up",
    thang: "The Workout",
    secondF: "CoFiA",
    wordsOfWisdom: "CoT",
    reuse: {
      title: "🫧x2",
      one: "🫧x2",
      many: "🫧x2s",
      manyTitle: "🫧x2s",
      done: "🫧x2'd",
    },
    cotFirst: true,
    cooldown: true,
  },
};

/** The words to use for a language; anything unrecognized falls back to F3. */
export function termsFor(language: string | undefined): Terms {
  return TERMS[language === "fia" ? "fia" : "f3"];
}

/**
 * Fixed text (written with F3's words) in the user's words: for FiA, "reuse" becomes "🫧x2"
 * ("reuses" "🫧x2s", "reused" "🫧x2'd", "reusing" "🫧x2'ing").
 */
export function inTermsOf(text: string, language: string | undefined): string {
  if (language !== "fia") return text;
  return text.replace(/\breus(e|es|ed|ing)\b/gi, (_, end: string) => {
    const tail = { e: "", es: "s", ed: "'d", ing: "'ing" }[
      end.toLowerCase() as "e" | "es" | "ed" | "ing"
    ];
    return `🫧x2${tail}`;
  });
}

/** How sure a line is, and where it came from. Exactly one per entry. */
export const PROVENANCES = ["said", "decided", "verified", "inferred", "observed", "unknown"] as const;
export type Provenance = (typeof PROVENANCES)[number];

export const PROVENANCE_MEANING: Readonly<Record<Provenance, string>> = {
  said: "the person's words, quoted",
  decided: "the person's decision",
  verified: "an agent checked it",
  inferred: "a guess, check before acting",
  observed: "a system event",
  unknown: "imported with no record of who said it, check before acting",
};

/**
 * Where an entry was learned. `you`: a DM with the person, shown only where that person is the
 * only human. `team`: shown wherever every human belongs to the workspace. `conversation`: shown
 * only where every human can read that conversation now (the host checks it live).
 */
export type Source =
  | { readonly kind: "you" }
  | { readonly kind: "team" }
  | { readonly kind: "conversation"; readonly id: string; readonly label?: string };

export type Author = {
  readonly kind: "person" | "agent" | "extractor" | "import" | "system";
  readonly id: string;
  readonly name: string;
};

/** One log entry. The log is append-only: an entry is never edited, only blanked on removal. */
export type Entry = {
  readonly id: number;
  /** ISO 8601 time. */
  readonly at: string;
  readonly author: Author;
  readonly tag: Provenance;
  readonly source: Source;
  readonly text: string;
  /** Spans every summary above this entry must keep verbatim. */
  readonly pins: readonly string[];
  /** Free text: the session, turn, message or commit it came from. */
  readonly origin?: string;
  /** This entry replaces the meaning of entry `corrects`. */
  readonly corrects?: number;
  /** This entry removes entry `removes`; the removed entry's text is blanked. */
  readonly removes?: number;
  /** Set on an entry whose text was blanked by a removal. */
  readonly blanked?: boolean;
  /** The host did not open this entry: it counts as a line, and its text and source are unknown. */
  readonly sealed?: boolean;
};

/** A summary of entries [lo, hi). Ranges are aligned powers of two, as in OptMem. */
export type SummaryNode = {
  readonly lo: number;
  readonly hi: number;
  readonly text: string;
  /** Every provenance under it. */
  readonly tags: readonly Provenance[];
  /** Every source under it: the node shows only where all of them are visible. */
  readonly sources: readonly Source[];
  /** Spans a summary above this one must keep. */
  readonly pins: readonly string[];
  readonly quotes: readonly string[];
  readonly napper: string;
  readonly at: string;
  /** What the checks found, for zoom: "2 quotes kept, 1 pin kept, 0 inferred". */
  readonly checks: string;
};

export type Limits = {
  /** The longest note, in bytes. */
  readonly entryBytes: number;
  /** The wake's budget, in tokens. */
  readonly wakeTokens: number;
  /** Blocks up to this size are napped from raw entries; larger ones from their halves. */
  readonly rawMax: number;
  /** The longest line a nap is ever offered, in bytes: older quotes and pins past it are let go. */
  readonly napBytes: number;
};

export const DEFAULT_LIMITS: Limits = { entryBytes: 280, wakeTokens: 12_000, rawMax: 16, napBytes: 5_000 };

/** The default budgets of the two layers (ADR-192). */
export const LAYER_TOKENS = { person: 12_000, agent: 4_000 } as const;
export type Layer = keyof typeof LAYER_TOKENS;

/** Thrown for every refusal; `code` is stable, `message` names the fix. */
export class MemoryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "MemoryError";
  }
}

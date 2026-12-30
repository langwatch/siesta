import { MemoryError, PROVENANCES, type Provenance, type Source } from "./types.ts";

export const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** How much of an overlong line a refusal repeats. */
const PAST_SHOWN = 400;

/** The start of what is past `limit` bytes in `text`, cut on a character boundary. */
export function pastLimit(text: string, limit: number): string {
  let used = 0;
  let index = 0;
  for (const char of text) {
    used += bytesOf(char);
    if (used > limit) break;
    index += char.length;
  }
  const past = text.slice(index);
  return past.length > PAST_SHOWN ? `${past.slice(0, PAST_SHOWN)}…` : past;
}

/** Double-quoted spans, straight or curly, without the quotes. */
export function quotesOf(text: string): string[] {
  const out: string[] = [];
  const pattern = /"([^"\n]{2,})"|“([^”\n]{2,})”/g;
  for (const match of text.matchAll(pattern)) {
    const span = (match[1] ?? match[2] ?? "").trim();
    if (span) out.push(span);
  }
  return out;
}

/** Backtick spans, for pins written inline. */
export function backticksOf(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? "").filter(Boolean);
}

export const normalise = (text: string): string => text.replace(/\s+/g, " ").trim();

/** True when `needle` appears in `hay`, ignoring runs of whitespace and quote style. */
export function containsVerbatim(hay: string, needle: string): boolean {
  const flat = (value: string) => normalise(value).replace(/[“”]/g, '"');
  return flat(hay).includes(flat(needle));
}

export function uniq<T>(items: readonly T[], key: (item: T) => string = String): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

export const sourceKey = (source: Source): string =>
  source.kind === "conversation" ? `conversation:${source.id}` : source.kind;

export function sourceTag(source: Source): string {
  if (source.kind === "you") return "[you]";
  if (source.kind === "team") return "[team]";
  const label = source.label?.trim();
  if (!label) return `[conv ${source.id}]`;
  return `[${label.startsWith("#") ? label : `#${label}`}]`;
}

export const tagText = (tags: readonly Provenance[]): string =>
  PROVENANCES.filter((tag) => tags.includes(tag))
    .map((tag) => `[${tag}]`)
    .join("");

/** Validates one line of memory text: one line, not empty, within the byte limit. */
export function checkLine({ text, limit }: { text: string; limit: number }): string {
  const line = text.trim();
  if (!line) throw new MemoryError("memory_entry_invalid", "Empty. A memory is one line of text.");
  if (/[\r\n]/.test(line)) {
    throw new MemoryError(
      "memory_entry_invalid",
      `${line.split(/\r?\n/).length} lines. A memory is one line: merge them, or note them separately.`,
    );
  }
  const size = bytesOf(line);
  if (size > limit) {
    throw new MemoryError(
      "memory_entry_too_long",
      `refused: ${size} bytes, limit ${limit}\n  over the limit: "…${pastLimit(line, limit)}"\ncut ${size - limit} bytes and run again.`,
    );
  }
  return line;
}

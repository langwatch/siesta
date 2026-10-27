import { viewsOf } from "./log.ts";
import { normalise } from "./text.ts";
import type { Entry } from "./types.ts";

const RULE_WORDS =
  /\b(always|never|from now on|don't|do not|dont|stop|must|no more|every time|whenever|instead of|make sure|remember to|please don't)\b|^no[,.!]\s/i;

/**
 * Sentences of a person's message that state a rule, a preference or a correction. They are
 * proposals for the agent's own `note`; nothing is written from here.
 */
export function ruleCandidates(message: string): string[] {
  const text = message.replace(/```[\s\S]*?```/g, " ");
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => normalise(sentence))
    .filter((sentence) => sentence.length >= 8 && sentence.length <= 240);
  return sentences.filter((sentence) => RULE_WORDS.test(sentence));
}

const STOP = new Set(["the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "is", "it", "be", "we", "i", "you"]);
const tokens = (text: string) =>
  new Set(
    normalise(text.toLowerCase())
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1 && !STOP.has(word)),
  );

/** How much of `rule`'s words a line holds, from 0 to 1. */
function overlap(rule: Set<string>, line: Set<string>): number {
  if (rule.size === 0) return 1;
  let hit = 0;
  for (const word of rule) if (line.has(word)) hit += 1;
  return hit / rule.size;
}

/** Rules (from a compaction summary, say) that no memory line already holds. */
export function rulesMissing({ rules, entries }: { rules: readonly string[]; entries: readonly Entry[] }): string[] {
  const lines = viewsOf({ entries })
    .filter((view) => !view.removed && !view.applied)
    .map((view) => tokens(view.text));
  return rules
    .map((rule) => normalise(rule))
    .filter(Boolean)
    .filter((rule) => {
      const words = tokens(rule);
      return !lines.some((line) => overlap(words, line) >= 0.6);
    });
}

import { sourceTag, tagText } from "./text.ts";
import { blockName } from "./tree.ts";
import { type Entry, MemoryError, type SummaryNode } from "./types.ts";

/**
 * The log as strict markdown: one `##` heading per entry with id, time, author and tags, the
 * text as the body, and a meta comment that makes the file parse back to the same entries.
 */
export function entryToMarkdown(entry: Entry): string {
  const time = entry.at.replace(/:\d\d(\.\d+)?Z$/, "Z").replace("T", " ");
  const author = entry.author.kind === "person" ? `${entry.author.name} (person)` : `${entry.author.kind} ${entry.author.name}`;
  const links = [
    entry.corrects !== undefined ? `corrects #${entry.corrects}` : "",
    entry.removes !== undefined ? `removes #${entry.removes}` : "",
  ].filter(Boolean);
  const head = [`#${entry.id}`, time, author, `[${entry.tag}] ${sourceTag(entry.source)}`, ...links].join(" · ");
  const meta = {
    at: entry.at,
    author: entry.author,
    tag: entry.tag,
    source: entry.source,
    pins: entry.pins,
    ...(entry.origin ? { origin: entry.origin } : {}),
    ...(entry.corrects !== undefined ? { corrects: entry.corrects } : {}),
    ...(entry.removes !== undefined ? { removes: entry.removes } : {}),
    ...(entry.blanked ? { blanked: true } : {}),
  };
  const body = entry.blanked ? "(removed)" : entry.text;
  const origin = entry.origin ? `\nsource: ${entry.origin}` : "";
  return `## ${head}\n${body}${origin}\n<!-- meta ${JSON.stringify(meta).replace(/--/g, "-\\u002d")} -->\n`;
}

export const logToMarkdown = (entries: readonly Entry[]): string => entries.map(entryToMarkdown).join("\n");

export function logFromMarkdown(markdown: string): Entry[] {
  const out: Entry[] = [];
  const blocks = markdown.split(/^## /m).slice(1);
  for (const block of blocks) {
    const lines = block.split("\n");
    const head = lines[0] ?? "";
    const id = Number(/^#(\d+)/.exec(head)?.[1]);
    const metaLine = lines.find((line) => line.startsWith("<!-- meta "));
    if (!Number.isInteger(id) || !metaLine) {
      throw new MemoryError("memory_log_invalid", `entry "${head.slice(0, 40)}" has no id or meta line`);
    }
    const meta = JSON.parse(metaLine.slice("<!-- meta ".length, -" -->".length)) as Omit<Entry, "id" | "text">;
    const end = lines.indexOf(metaLine);
    const bodyLines = lines.slice(1, end).filter((line) => !line.startsWith("source: "));
    const text = meta.blanked ? "" : bodyLines.join("\n").trim();
    out.push({ ...meta, id, text });
  }
  return out;
}

export function nodeToMarkdown(node: SummaryNode): string {
  return [
    `# ${blockName([node.lo, node.hi])}`,
    `${tagText(node.tags)} ${node.sources.map(sourceTag).join(" ")} ${node.text}`,
    `napped by: ${node.napper} · ${node.at} · checks: ${node.checks}`,
    `<!-- meta ${JSON.stringify(node).replace(/--/g, "-\\u002d")} -->`,
    "",
  ].join("\n");
}

export function nodeFromMarkdown(markdown: string): SummaryNode {
  const metaLine = markdown.split("\n").find((line) => line.startsWith("<!-- meta "));
  if (!metaLine) throw new MemoryError("memory_log_invalid", "summary node has no meta line");
  return JSON.parse(metaLine.slice("<!-- meta ".length, -" -->".length)) as SummaryNode;
}

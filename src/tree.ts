import { MemoryError } from "./types.ts";

/** A block [lo, hi): an aligned power-of-two range of entry ids. */
export type Block = readonly [lo: number, hi: number];

export const blockName = ([lo, hi]: Block): string => (hi - lo === 1 ? `#${lo}` : `#${lo}-${hi - 1}`);

/** Parses `a-b` (inclusive, as the wake prints it) and checks it is a real block. */
export function parseBlock(text: string): Block {
  const match = /^#?(\d+)-(\d+)$/.exec(text.trim());
  if (!match) throw new MemoryError("memory_block_invalid", `'${text}' is not a block id. Copy one from the wake, like 16-31.`);
  const lo = Number(match[1]);
  const hi = Number(match[2]) + 1;
  const size = hi - lo;
  if (size < 2 || (size & (size - 1)) !== 0 || lo % size !== 0) {
    throw new MemoryError(
      "memory_block_invalid",
      `${text.trim().replace(/^#/, "")} is not a block. Copy the id printed by the wake, like 16-31.`,
    );
  }
  return [lo, hi];
}

export const halvesOf = ([lo, hi]: Block): [Block, Block] => {
  const mid = (lo + hi) / 2;
  return [
    [lo, mid],
    [mid, hi],
  ];
};

/** Every block of size two or more that holds entry `id`, smallest first, up to `total`. */
export function blocksAbove({ id, total }: { id: number; total: number }): Block[] {
  const out: Block[] = [];
  for (let size = 2; size <= Math.max(2, total * 2); size *= 2) {
    const lo = Math.floor(id / size) * size;
    out.push([lo, lo + size]);
    if (size >= total) break;
  }
  return out;
}

function tile(total: number, alpha: number): Block[] {
  let root = 1;
  while (root < total) root *= 2;
  const out: Block[] = [];
  const stack: Block[] = [[0, root]];
  while (stack.length > 0) {
    const block = stack.pop() as Block;
    const [lo, hi] = block;
    if (lo >= total) continue;
    const size = hi - lo;
    if (size > 1 && (hi > total || size > alpha * (total - lo))) {
      const [left, right] = halvesOf(block);
      stack.push(right, left);
    } else {
      out.push(block);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * The blocks the wake prints: at most `lines` of them, finest near the newest entry, as
 * OptMem's cover. Everything fits uncompressed while `total <= lines`.
 */
export function cover({ total, lines }: { total: number; lines: number }): Block[] {
  if (total <= 0) return [];
  if (total <= lines) return Array.from({ length: total }, (_, i): Block => [i, i + 1]);
  let low = 0;
  let high = 1;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (tile(total, mid).length > lines) low = mid;
    else high = mid;
  }
  const out = tile(total, high);
  while (out.length < lines) {
    let widest = -1;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      const [lo, hi] = out[i] as Block;
      if (hi - lo > 1) {
        widest = i;
        break;
      }
    }
    if (widest < 0) break;
    out.splice(widest, 1, ...halvesOf(out[widest] as Block));
  }
  return out;
}

/** The summary blocks a cover needs, with the halves a large block is napped from. */
export function neededBlocks({ blocks, rawMax }: { blocks: readonly Block[]; rawMax: number }): Block[] {
  const out = new Map<string, Block>();
  const visit = (block: Block) => {
    const size = block[1] - block[0];
    if (size < 2) return;
    out.set(`${block[0]}-${block[1]}`, block);
    if (size > rawMax) for (const half of halvesOf(block)) visit(half);
  };
  for (const block of blocks) visit(block);
  return [...out.values()].sort((a, b) => a[1] - a[0] - (b[1] - b[0]) || a[0] - b[0]);
}

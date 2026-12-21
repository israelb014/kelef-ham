// Compact archive format shared by the backfill script, the Worker and the apps.
import type { ParsedDraw } from './parse';

export interface Chunk { year: number; first_seq: number; cards: string; days: string }

/** draws must be chronological; seq starts at 1. */
export function buildChunks(draws: { date: string; cards: number[] }[]): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: Chunk | null = null, lastDay = '', count = 0;
  const days: string[] = [];
  const flushDay = () => { if (lastDay && cur) { days.push(`${lastDay}:${count}`); } };
  draws.forEach((d, i) => {
    const year = Number(d.date.slice(0, 4));
    if (!cur || cur.year !== year) {
      flushDay(); if (cur) cur.days = days.splice(0).join(';');
      lastDay = ''; count = 0;
      cur = { year, first_seq: i + 1, cards: '', days: '' };
      chunks.push(cur);
    }
    if (d.date !== lastDay) { flushDay(); lastDay = d.date; count = 0; }
    count++;
    cur.cards += d.cards.join('');
  });
  flushDay(); if (cur) (cur as Chunk).days = days.join(';');
  return chunks;
}

/** Append one draw to the chunk of its year (Worker side). */
export function appendToChunk(chunk: Chunk | null, seq: number, d: Pick<ParsedDraw, 'date' | 'cards'>): Chunk {
  const year = Number(d.date.slice(0, 4));
  if (!chunk || chunk.year !== year) return { year, first_seq: seq, cards: d.cards.join(''), days: `${d.date}:1` };
  const parts = chunk.days ? chunk.days.split(';') : [];
  const last = parts.at(-1);
  if (last && last.startsWith(d.date + ':')) parts[parts.length - 1] = `${d.date}:${Number(last.split(':')[1]) + 1}`;
  else parts.push(`${d.date}:1`);
  return { ...chunk, cards: chunk.cards + d.cards.join(''), days: parts.join(';') };
}

export interface Archive {
  n: number;
  cards: Uint8Array;        // 4 per draw
  dayOfDraw: Uint32Array;   // index into days
  days: string[];           // YYYY-MM-DD
  monthOfDay: Uint32Array;  // running month index
}

export function decodeArchive(chunks: Chunk[]): Archive {
  chunks = [...chunks].sort((a, b) => a.year - b.year);
  const n = chunks.reduce((s, c) => s + c.cards.length / 4, 0);
  const cards = new Uint8Array(n * 4), dayOfDraw = new Uint32Array(n);
  const days: string[] = [];
  let i = 0, di = 0;
  const enc = new TextEncoder();
  for (const c of chunks) {
    const bytes = enc.encode(c.cards);
    for (let k = 0; k < bytes.length; k++) bytes[k] -= 48;
    cards.set(bytes, i * 4);
    for (const part of c.days.split(';')) {
      if (!part) continue;
      const [date, cnt] = part.split(':');
      days.push(date);
      for (let j = 0; j < Number(cnt); j++) dayOfDraw[i + j] = di;
      i += Number(cnt); di++;
    }
  }
  const monthOfDay = new Uint32Array(days.length);
  let m = -1, last = '';
  days.forEach((d, k) => { const mo = d.slice(0, 7); if (mo !== last) { m++; last = mo; } monthOfDay[k] = m; });
  return { n, cards, dayOfDraw, days, monthOfDay };
}

import { CARDS, SUITS } from '../../src/shared/rules';
import type { Picks } from '../../src/shared/ev';
import { ICONS, suitIcon, isRed } from './icons';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const money = (x: number, digits = 0) => `${x.toLocaleString('he-IL', { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) })} ₪`;
export const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
export const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${money(Math.abs(x))}`;
export const odds = (p: number) => (p > 0 ? `<span dir="ltr" style="unicode-bidi:isolate">1:${(1 / p).toLocaleString('en-US', { maximumFractionDigits: p > 0.1 ? 2 : 0 })}</span>` : '—');
export const dmy = (iso: string) => iso.split('-').reverse().join('/');

/** Big playing card with flip animation. */
export function playingCard(suit: number, card: number): string {
  const v = CARDS[card];
  return `<div class="pc ${isRed(suit) ? 'red' : ''}" role="img" aria-label="${SUITS[suit].he} ${v}">
    <div class="face"><span class="corner">${v}${suitIcon(suit)}</span><div style="display:grid;justify-items:center"><span class="v">${v}</span>${suitIcon(suit, 'mid')}</div><span class="corner b">${v}${suitIcon(suit)}</span></div>
    <div class="back"></div></div>`;
}
export const deal = (cards: number[]) => `<div class="deal">${cards.map((c, s) => playingCard(s, c)).join('')}</div>`;

/** Small inline cards. hits: drawn cards to highlight. */
export function miniPicks(p: Picks, drawn?: number[]): string {
  return `<span class="mini-cards">${p.map((a, s) => a.map((c) => `<span class="mc ${isRed(s) ? 'red' : ''} ${drawn && drawn[s] === c ? 'hit' : ''}">${suitIcon(s)}${CARDS[c]}</span>`).join('')).join('')}</span>`;
}
export const miniDraw = (cards: number[]) => miniPicks(cards.map((c) => [c]));

let ringId = 0;
export function ring(frac: number, big: string, small: string, size = 120): string {
  const r = 52, c = 2 * Math.PI * r, id = `rg${ringId++}`;
  const off = c * (1 - Math.max(0, Math.min(1, frac)));
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg viewBox="0 0 120 120"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb547"/><stop offset="1" stop-color="#ff5a1f"/></linearGradient></defs>
    <circle class="track" cx="60" cy="60" r="${r}" fill="none" stroke-width="11"/>
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="url(#${id})" stroke-width="11" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" style="transition:stroke-dashoffset 1s"/></svg>
    <div class="in"><div><b class="num" dir="ltr" style="unicode-bidi:isolate">${big}</b><span>${small}</span></div></div></div>`;
}

export function toast(msg: string) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

export const tag = (text: string, kind: '' | 'good' | 'bad' | 'warn' = '', icon = '') => `<span class="tag ${kind}">${icon}${esc(text)}</span>`;
export { ICONS, suitIcon, isRed };

// ---------- charts (hand-written SVG) ----------
/** Vertical bars for one suit: 8 cards, with the expected value as a dashed line. Hover shows the value. */
export function barChart(values: number[], expected: number, labels: string[], opts: { h?: number; fmt?: (v: number) => string; gap?: number; showLabel?: (i: number) => boolean; aria?: string } = {}): string {
  const W = 320, H = opts.h ?? 120, pad = 18, top = 8, gap = opts.gap ?? 3;
  const max = Math.max(expected * 1.25, ...values) || 1;
  const bw = (W - 8) / values.length;
  const y = (v: number) => top + (H - pad - top) * (1 - v / max);
  const fmt = opts.fmt ?? ((v: number) => String(v));
  const bars = values.map((v, i) => {
    const x = 4 + i * bw + gap, w = bw - 2 * gap, yy = y(v), base = H - pad;
    const hgt = Math.max(0, base - yy);
    // rounded top, square base
    const rr = Math.min(4, w / 2, hgt);
    const d = `M${x},${base} V${yy + rr} Q${x},${yy} ${x + rr},${yy} H${x + w - rr} Q${x + w},${yy} ${x + w},${yy + rr} V${base} Z`;
    return `<g class="hov" data-tip="${esc(labels[i])}: ${esc(fmt(v))}"><rect x="${4 + i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/><path d="${d}" fill="${v >= expected ? '#ff7a3d' : '#8a5a48'}"/>${!opts.showLabel || opts.showLabel(i) ? `<text x="${x + w / 2}" y="${H - 4}" text-anchor="middle">${esc(labels[i])}</text>` : ''}</g>`;
  }).join('');
  return `<div style="position:relative"><svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(opts.aria ?? 'תדירות לפי קלף')}">${bars}<line class="exp" x1="2" x2="${W - 2}" y1="${y(expected)}" y2="${y(expected)}"/></svg></div>`;
}

export const SIM_COLORS = ['#E8603A', '#2E9FD0', '#B8921C', '#9B72E8', '#3BAE74'];

/** Multi-series line chart, one y axis (net ₪), legend + end labels + crosshair tooltip. */
/** endLabels: a short name per series, drawn at the line's end (direct labels); dash: stroke-dasharray for a series. */
export function lineChart(series: { name: string; points: number[]; dash?: string }[], xLabels: string[], opts: { yFmt?: (v: number) => string; aria?: string; legend?: boolean; endLabels?: string[] } = {}): string {
  const yFmt = opts.yFmt ?? ((v: number) => `${Math.round(v / 1000)}k`);
  const W = 340, H = 220, l = 46, r = opts.endLabels ? 62 : 8, t = 10, b = 24;
  const all = series.flatMap((s) => s.points);
  let min = Math.min(0, ...all), max = Math.max(0, ...all);
  if (min === max) max = min + 1;
  const n = Math.max(...series.map((s) => s.points.length));
  const x = (i: number) => l + ((W - l - r) * i) / Math.max(1, n - 1);
  const y = (v: number) => t + ((H - t - b) * (max - v)) / (max - min);
  const ticks = 4;
  const grid = Array.from({ length: ticks + 1 }, (_, i) => min + ((max - min) * i) / ticks).map((v) => `<line class="grid" x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}"/><text x="${l - 6}" y="${y(v) + 4}" text-anchor="end">${esc(yFmt(v))}</text>`).join('');
  const zero = `<line x1="${l}" x2="${W - r}" y1="${y(0)}" y2="${y(0)}" stroke="#b59a8b" stroke-width="1"/>`;
  const lines = series.map((s, k) => `<path d="${s.points.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')}" fill="none" stroke="${SIM_COLORS[k]}" stroke-width="2" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`).join('');
  const xl = [...new Set([0, Math.floor(n / 2), n - 1])].map((i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${esc(xLabels[i] ?? '')}</text>`).join('');
  // direct labels: at each line's last point, pushed apart so they never overlap
  let ends = '';
  if (opts.endLabels) {
    const gap = 13, lo = t + 8, hi = H - b - 2;
    const pos = series.map((s, k) => ({ k, y: y(s.points[s.points.length - 1] ?? 0) + 4 })).sort((a, c) => a.y - c.y);
    for (let i = 0; i < pos.length; i++) pos[i].y = Math.max(pos[i].y, i ? pos[i - 1].y + gap : lo);
    for (let i = pos.length - 1; i >= 0; i--) pos[i].y = Math.min(pos[i].y, i < pos.length - 1 ? pos[i + 1].y - gap : hi);
    ends = pos.map(({ k, y: yy }) => `<text x="${(x(n - 1) + 5).toFixed(1)}" y="${yy.toFixed(1)}" text-anchor="start" style="fill:${SIM_COLORS[k]};font-weight:700">${esc(opts.endLabels![k] ?? '')}</text>`).join('');
  }
  const legend = opts.legend === false ? '' : `<div class="legend">${series.map((s, k) => `<span><i style="background:${SIM_COLORS[k]}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  const data = esc(JSON.stringify({ series: series.map((s) => s.points), names: series.map((s) => s.name), xLabels, n, l, r, W }));
  return `<div class="linechart" style="position:relative" data-chart="${data}"><svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(opts.aria ?? 'יתרה לאורך זמן לכל אסטרטגיה')}">${grid}${zero}${lines}${xl}${ends}<line class="cross" x1="0" x2="0" y1="${t}" y2="${H - b}" stroke="#f7e9de" stroke-width="1" opacity="0"/></svg></div>${legend}`;
}

// ---------- Lotto balls (SVG) ----------
let ballId = 0;
/** One Lotto ball. strong = the strong number (ember glow, same accent as the rest of the app). */
export function ball(n: number, o: { strong?: boolean; size?: number; hit?: boolean; i?: number; anim?: boolean } = {}): string {
  const id = `bl${ballId++}`, size = o.size ?? 44;
  const fill = o.strong ? `<radialGradient id="${id}" cx="36%" cy="30%" r="75%"><stop offset="0" stop-color="#ffd08a"/><stop offset=".45" stop-color="#ff8a3d"/><stop offset="1" stop-color="#c63d0e"/></radialGradient>`
    : `<radialGradient id="${id}" cx="36%" cy="30%" r="75%"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#fff1e3"/><stop offset="1" stop-color="#d9bba5"/></radialGradient>`;
  return `<span class="ball ${o.strong ? 'strong' : ''} ${o.hit ? 'hit' : ''} ${o.anim === false ? '' : 'anim'}" style="width:${size}px;height:${size}px;--i:${o.i ?? 0}" role="img" aria-label="${o.strong ? `חזק ${n}` : n}${o.hit ? ' (פגיעה)' : ''}"><svg viewBox="0 0 40 40"><defs>${fill}</defs>
    <circle cx="20" cy="20" r="18.5" fill="url(#${id})"/>${o.hit ? '<circle cx="20" cy="20" r="19" fill="none" stroke="#57d08f" stroke-width="2"/>' : ''}
    ${o.strong ? '' : '<circle cx="20" cy="20" r="11.5" fill="#fffaf4" opacity=".9"/>'}
    <ellipse cx="14" cy="11" rx="6" ry="3.4" fill="#fff" opacity="${o.strong ? '.45' : '.7'}" transform="rotate(-30 14 11)"/>
    <text x="20" y="20" dy=".36em" text-anchor="middle" font-size="${n > 9 ? 15 : 16}" font-weight="800" fill="${o.strong ? '#fff' : '#2a1711'}">${n}</text></svg></span>`;
}
/** 6 numbers + strong number(s). drawn = highlight hits against a draw. */
export function balls(nums: number[], strong: number[], o: { size?: number; anim?: boolean; drawn?: { nums: number[]; strong: number } } = {}): string {
  const hitN = new Set(o.drawn?.nums ?? []);
  let i = 0;
  return `<div class="balls">${nums.map((n) => ball(n, { size: o.size, anim: o.anim, i: i++, hit: hitN.has(n) })).join('')}${strong.length ? '<span class="bsep" aria-hidden="true"></span>' : ''}${strong.map((n) => ball(n, { strong: true, size: o.size, anim: o.anim, i: i++, hit: o.drawn?.strong === n })).join('')}</div>`;
}

/** Wires hover tooltips for bar charts (data-tip) and line charts (crosshair). */
export function wireCharts(root: HTMLElement) {
  root.querySelectorAll<SVGGElement>('.hov').forEach((g) => {
    const box = g.closest('div') as HTMLElement;
    const show = (e: Event) => {
      let tip = box.querySelector<HTMLElement>('.tip');
      if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; box.append(tip); }
      const rc = (g.querySelector('path') as SVGPathElement).getBoundingClientRect(), bc = box.getBoundingClientRect();
      tip.textContent = g.dataset.tip ?? '';
      tip.style.left = `${rc.left - bc.left + rc.width / 2}px`; tip.style.top = `${rc.top - bc.top}px`;
      e.stopPropagation();
    };
    g.addEventListener('pointerenter', show); g.addEventListener('click', show);
    g.addEventListener('pointerleave', () => box.querySelector('.tip')?.remove());
  });
  root.querySelectorAll<HTMLElement>('.linechart').forEach((box) => {
    const d = JSON.parse(box.dataset.chart!);
    const svgEl = box.querySelector('svg')!, cross = svgEl.querySelector('.cross') as SVGLineElement;
    const move = (e: PointerEvent) => {
      const rc = svgEl.getBoundingClientRect();
      const vx = ((e.clientX - rc.left) / rc.width) * d.W;
      const i = Math.max(0, Math.min(d.n - 1, Math.round(((vx - d.l) / (d.W - d.l - d.r)) * (d.n - 1))));
      const px = d.l + ((d.W - d.l - d.r) * i) / Math.max(1, d.n - 1);
      cross.setAttribute('x1', String(px)); cross.setAttribute('x2', String(px)); cross.setAttribute('opacity', '.5');
      let tip = box.querySelector<HTMLElement>('.tip');
      if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; tip.style.whiteSpace = 'normal'; tip.style.width = '170px'; box.append(tip); }
      tip.innerHTML = `<b>${esc(d.xLabels[i])}</b><br>${d.names.map((nm: string, k: number) => `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${SIM_COLORS[k]}"></span> ${esc(nm)}: <span dir="ltr" style="unicode-bidi:isolate">${Math.round(d.series[k][i]).toLocaleString('he-IL')} ₪</span>`).join('<br>')}`;
      tip.style.left = `${(px / d.W) * rc.width}px`; tip.style.top = '20px'; tip.style.transform = `translate(${px / d.W > 0.5 ? '-105%' : '5%'}, 0)`;
    };
    svgEl.addEventListener('pointermove', move);
    svgEl.addEventListener('pointerleave', () => { cross.setAttribute('opacity', '0'); box.querySelector('.tip')?.remove(); });
  });
}

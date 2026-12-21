import rulesJson from '../../rules.json';
import taxJson from '../../tax.json';

export type GameId = 'c1' | 'c2' | 'c3' | 'c4' | 'rav';
export interface Game { he: string; suits: number; prizes: Record<string, number> }
export interface Rules {
  source: { howToPlay: string; results: string; archiveCsv: string; checkedAt: string; note: string };
  deck: { suits: { id: string; he: string; symbol: string }[]; cards: string[]; note: string };
  games: Record<GameId, Game>;
  forms: {
    regular: { he: string; stakes: number[] };
    system: { he: string; stakes: number[]; maxCardsPerSuit: number; minCardsInOneSuit: number; note: string };
    multiDraw: { he: string; draws: number[] };
  };
  schedule: { note: string; byWeekday: Record<string, string[]> };
  tax: Tax;
  fingerprint: string;
}

/** Israeli tax on lottery prizes (tax.json, from the Tax Authority). Shared by Chance and Lotto. */
export interface Tax { exempt: number; noExemptFrom: number; rate: number; surtaxFrom: number; surtaxRate: number; validFrom: string; formula: string; withheldAtSource: boolean; source: Record<string, string> }
export const TAX = taxJson as unknown as Tax;
export const RULES = { ...(rulesJson as object), tax: TAX } as unknown as Rules;
export const GAME_IDS: GameId[] = ['c1', 'c2', 'c3', 'c4', 'rav'];

/** Suit order used everywhere in the app: ♠ ♥ ♦ ♣ (index 0..3). Card values 0..7 = 7,8,9,10,J,Q,K,A. */
export const SUITS = RULES.deck.suits;
export const CARDS = RULES.deck.cards;
export const N_CARDS = CARDS.length; // 8
export const N_SUITS = SUITS.length; // 4

export function cardIndex(label: string): number {
  const i = CARDS.indexOf(label.trim().toUpperCase());
  if (i < 0) throw new Error(`unknown card "${label}"`);
  return i;
}
export const cardLabel = (i: number) => CARDS[i];

/** Title line like "♠A ♥9 ♦K ♣7" */
export function drawText(cards: number[]): string {
  return cards.map((c, i) => `${SUITS[i].symbol}${CARDS[c]}`).join(' ');
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardCatalog, CardData, DeckList, SetInfo } from '@bs-web/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_ROOT = path.join(REPO_ROOT, 'data');

export interface LoadedGameData {
  sets: SetInfo[];
  cards: CardData[];
  catalog: CardCatalog;
  starterDecks: DeckList[];
  rules: Record<string, unknown>;
}

export function loadGameData(): LoadedGameData {
  const setsPath = path.join(DATA_ROOT, 'sets.json');
  const sets: SetInfo[] = fs.existsSync(setsPath)
    ? JSON.parse(fs.readFileSync(setsPath, 'utf-8'))
    : [];

  const cardsDir = path.join(DATA_ROOT, 'cards');
  const cards: CardData[] = [];
  const catalog: CardCatalog = {};

  if (fs.existsSync(cardsDir)) {
    const files = fs.readdirSync(cardsDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const list: CardData[] = JSON.parse(
        fs.readFileSync(path.join(cardsDir, file), 'utf-8')
      );
      for (const c of list) {
        if (!catalog[c.id]) {
          catalog[c.id] = c;
          cards.push(c);
        }
      }
    }
  }

  const decksPath = path.join(DATA_ROOT, 'starter_decks.json');
  const starterDecks: DeckList[] = fs.existsSync(decksPath)
    ? JSON.parse(fs.readFileSync(decksPath, 'utf-8'))
    : [];

  const rulesPath = path.join(DATA_ROOT, 'rules_eternal_v17.json');
  const rules: Record<string, unknown> = fs.existsSync(rulesPath)
    ? JSON.parse(fs.readFileSync(rulesPath, 'utf-8'))
    : {};

  return { sets, cards, catalog, starterDecks, rules };
}

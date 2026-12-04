import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { loadGameData, REPO_ROOT } from './dataLoader.js';
import { RoomManager } from './roomManager.js';

const PORT = Number(process.env.PORT || 8787);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const gameData = loadGameData();
console.log(
  `[BS-Web Server] Loaded ${gameData.cards.length} cards across ${gameData.sets.length} sets, ${gameData.starterDecks.length} starter decks.`
);

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '1mb' }));

// REST API endpoints
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    cards: gameData.cards.length,
    sets: gameData.sets.length,
    starterDecks: gameData.starterDecks.length,
  });
});

app.get('/api/sets', (_req, res) => {
  res.json(gameData.sets);
});

app.get('/api/cards', (req, res) => {
  const setCode = typeof req.query.set === 'string' ? req.query.set : null;
  if (setCode) {
    res.json(gameData.cards.filter((c) => c.setCode === setCode));
    return;
  }
  res.json(gameData.cards);
});

app.get('/api/starter-decks', (_req, res) => {
  res.json(gameData.starterDecks);
});

app.get('/api/rules', (_req, res) => {
  res.json(gameData.rules);
});

// Serve official card images from client/public/cards
const cardsImgDir = path.join(REPO_ROOT, 'client', 'public', 'cards');
if (fs.existsSync(cardsImgDir)) {
  app.use('/cards', express.static(cardsImgDir, { maxAge: '7d' }));
}

// Serve built frontend in production (single-service public deploy support)
const clientDistDir = path.join(REPO_ROOT, 'client', 'dist');
if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const roomManager = new RoomManager(gameData.catalog, gameData.starterDecks);

wss.on('connection', (ws) => {
  roomManager.registerConnection(ws);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[BS-Web Server] Listening on http://0.0.0.0:${PORT} (WebSocket at /ws)`);
});

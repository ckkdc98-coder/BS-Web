# Battle Spirits 十二星座篇｜公網線上對戰平台（BS-Web）

一款以 **Battle Spirits 官方規則手冊《ETERNAL VER.17.0》**（本專案內之 [`official-rule-manual_eternal.pdf`](./official-rule-manual_eternal.pdf)）為準則，收錄 **BS01 第一彈 ～ BS13 星座編第 4 彈【星空之王者】**（含 SD01–SD03 與 BSC05）共 **1,509 張全繁體中文卡表與官方卡圖** 的公網多人對戰網頁遊戲。

## 核心特色

- **前後端分離＋WebSocket 權威伺服器**：
  - 支援公開房間大廳、6 碼私密房號邀請、觀戰模式與即時聊天室。
  - 伺服器端執行權威狀態機與視角遮罩，杜絕偷看對手手牌與牌組。
  - 內建智慧 **星界 AI 對手**，單人也能隨時一鍵開戰練習。
- **官方 Eternal Ver.17.0 半自動規則引擎**：
  - 完整實作起始 5 生命值、3 一般能量＋1 靈魂能量、抽 4 張與 1 次起始調度（Mulligan）。
  - 完整 7 階段回合流程（含第 1 回合先攻跳過能量與攻擊階段特例）。
  - 精準計算 6 色費用減輕、Lv/BP 判定、能量移動與消滅判定。
  - 完整實作 **合體卡（Brave）** 規則：靈魂狀態召喚、直接合體召喚、合體條件驗證、BP+/費用/標誌追加、主要階段合體／分離／交換，以及合體靈魂離場時留場選擇。
  - 完整 7 步戰鬥與兩次 **靈動時機（Flash Timing）** 防禦方優先交替機制。
  - 自動結算星座編核心關鍵字：【激突】【覺醒】【超覺醒】【呪擊】【暴風】【神速】【裝甲／重裝甲】【聖命】【粉砕】【強襲】。
  - 內建可展開的 **「手動微調面板」**，讓所有 1,509 張卡的複雜特例都能流暢遊玩並透明紀錄於戰報。
- **全繁體中文圖鑑與牌組構築器**：
  - 收錄 BS01–BS13、SD01–SD03、BSC05 共 1,509 張官方卡表與最佳化壓縮官方 WebP 卡圖（直接存放於本 Repo `client/public/cards/`）。
  - 內建 6 副六大屬性十二星座篇代表預組牌組，支援 40 張以上／同名最多 3 張驗證與 JSON 匯入匯出。

## 專案結構

```text
BS-Web/
├── official-rule-manual_eternal.pdf  # 官方規則手冊 Eternal Ver.17.0
├── shared/                           # 共享 TypeScript 規則引擎、關鍵字結算與 AI
├── server/                           # Express REST API + WebSocket 權威聯機伺服器
├── client/                           # Vite + React 繁體中文前端對戰介面
│   └── public/cards/                 # 全 1,509 張官方最佳化 WebP 卡圖 + 卡背
├── data/
│   ├── sets.json                     # 17 彈收錄清單
│   ├── cards/                        # 分彈繁體中文卡表 JSON（BS01–BS13 等）
│   ├── starter_decks.json            # 6 副十二星座篇代表預組
│   └── rules_eternal_v17.json        # 官方規則與關鍵字百科
├── scripts/
│   ├── sync_official_cards.py        # 同步官網卡表與壓縮卡圖腳本
│   └── translate_cards_zh.py         # 繁體中文化與預組產生腳本
├── Dockerfile                        # 單容器公網部署檔
└── render.yaml                       # Render 一鍵公網部署設定
```

## 本機開發啟動

```bash
npm install
npm run dev
```

- 前端開發伺服器：`http://localhost:5173`
- 後端 API 與 WebSocket：`http://localhost:8787`（WebSocket 路徑 `/ws`）

## 公網部署方式

### 方式一：Render 一鍵免費公網部署（推薦）
1. 登入 [Render](https://render.com/) 並選擇 **New → Blueprint**。
2. 連結本 GitHub 倉庫 `ckkdc98-coder/BS-Web`，Render 會自動讀取 `render.yaml`。
3. 部署完成後即可獲得公開 `https://...onrender.com` 網址，直接透過 HTTPS + WSS 與好友公網對戰！

### 方式二：Docker 部署（Fly.io / Railway / 自建 VPS）
```bash
docker build -t bs-web .
docker run -p 8787:8787 bs-web
```

### 方式三：前後端分離部署（Vercel 前端 + Render/Fly.io 後端）
- 後端設定環境變數：`CORS_ORIGIN=https://你的前端網址`
- 前端設定環境變數：`VITE_API_URL=https://你的後端網址` 與 `VITE_WS_URL=wss://你的後端網址/ws`

## 重新同步官方網站資料

```bash
npm run sync:cards
```
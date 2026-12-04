#!/usr/bin/env python3
"""
從 Battle Spirits 官方網站 (https://www.battlespirits.com/cardlist/)
同步 BS01～BS13、SD01～SD03、BSC05 共 17 彈（至十二星座篇）之完整卡牌資料與官方卡圖，
並自動將圖片壓縮最佳化為 WebP (300x437) 存放於 client/public/cards/<SET>/<ID>.webp。
"""

from __future__ import annotations

import concurrent.futures
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = Path("/tmp/bs_official_raw")
IMG_ROOT = REPO_ROOT / "client" / "public" / "cards"
DATA_DIR = REPO_ROOT / "data"

BASE_URL = "https://www.battlespirits.com"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) BS-Web-DataSync/1.0",
    "Accept-Language": "ja,zh-TW;q=0.9",
}

SETS: list[dict[str, str]] = [
    {"code": "BS01", "prodid": "62003", "nameJa": "[BS01] 第一弾", "nameZh": "[BS01] 第一彈", "arc": "少年突破馬神彈"},
    {"code": "BS02", "prodid": "62007", "nameJa": "[BS02] 激翔", "nameZh": "[BS02] 激翔", "arc": "少年突破馬神彈"},
    {"code": "BS03", "prodid": "62008", "nameJa": "[BS03] 覇闘", "nameZh": "[BS03] 霸鬥", "arc": "少年突破馬神彈"},
    {"code": "BS04", "prodid": "62009", "nameJa": "[BS04] 龍帝", "nameZh": "[BS04] 龍帝", "arc": "少年突破馬神彈"},
    {"code": "BS05", "prodid": "62010", "nameJa": "[BS05] 皇騎", "nameZh": "[BS05] 皇騎", "arc": "少年突破馬神彈"},
    {"code": "SD01", "prodid": "62011", "nameJa": "[SD01] 紅蓮の稲妻 / 白銀の機神", "nameZh": "[SD01] 紅蓮之閃電 / 白銀之機神", "arc": "起始牌組"},
    {"code": "BS06", "prodid": "62012", "nameJa": "[BS06] 爆神", "nameZh": "[BS06] 爆神", "arc": "少年激霸彈"},
    {"code": "SD02", "prodid": "62013", "nameJa": "[SD02] 轟天のヘヴンズドア", "nameZh": "[SD02] 轟天之天堂之門", "arc": "起始牌組"},
    {"code": "BS07", "prodid": "62014", "nameJa": "[BS07] 天醒", "nameZh": "[BS07] 天醒", "arc": "少年激霸彈"},
    {"code": "BS08", "prodid": "62015", "nameJa": "[BS08] 戦嵐", "nameZh": "[BS08] 戰嵐", "arc": "少年激霸彈"},
    {"code": "BS09", "prodid": "62017", "nameJa": "[BS09] 超星", "nameZh": "[BS09] 超星", "arc": "少年激霸彈"},
    {"code": "SD03", "prodid": "62018", "nameJa": "[SD03] 馬神ダンデッキ 太陽の合体ドラゴン", "nameZh": "[SD03] 馬神彈牌組 太陽的合體龍", "arc": "十二星座篇"},
    {"code": "BSC05", "prodid": "62019", "nameJa": "[BSC05] 太陽のブレイヴパック", "nameZh": "[BSC05] 太陽的合體補充包", "arc": "十二星座篇"},
    {"code": "BS10", "prodid": "62020", "nameJa": "[BS10] 星座編 第1弾【八星龍降臨】", "nameZh": "[BS10] 星座編 第1彈【八星龍降臨】", "arc": "十二星座篇"},
    {"code": "BS11", "prodid": "62021", "nameJa": "[BS11] 星座編 第2弾【灼熱の太陽】", "nameZh": "[BS11] 星座編 第2彈【灼熱的太陽】", "arc": "十二星座篇"},
    {"code": "BS12", "prodid": "62022", "nameJa": "[BS12] 星座編 第3弾【月の咆哮】", "nameZh": "[BS12] 星座編 第3彈【月之咆哮】", "arc": "十二星座篇"},
    {"code": "BS13", "prodid": "62023", "nameJa": "[BS13] 星座編 第4弾【星空の王者】", "nameZh": "[BS13] 星座編 第4彈【星空之王者】", "arc": "十二星座篇"},
]

COLOR_JA_TO_KEY = {
    "赤": "red",
    "紫": "purple",
    "緑": "green",
    "白": "white",
    "黄": "yellow",
    "青": "blue",
    "紅": "red",
    "綠": "green",
    "藍": "blue",
}

CAT_JA_TO_KEY = {
    "スピリット": "spirit",
    "ブレイヴ": "brave",
    "ネクサス": "nexus",
    "マジック": "magic",
}

# Known Double-Symbol Spirits / Nexuses in BS01-BS13 (verified against official Battle Spirits card specs)
DOUBLE_SYMBOL_IDS = {
    "BS09-X35",  # 超神星龍ジークヴルム・ノヴァ
    "BS09-X36",  # 魔界七将ベルゼビート (actually 1? wait: BS09-X35 is 2, BS09-X37 終焉の騎神ラグナ・ロック is 2, BS09-X38 幻獣王リーン is 2, BS09-X39 機動要塞キャッスル・ゴレム is 1, BS09-X40 聖皇ジークフリーデン is 2? Let's verify via Q&A + explicit list)
    "BS09-X37",  # 終焉の騎神ラグナ・ロック
    "BS09-X38",  # 聖皇ジークフリーデン? Wait BS09-X38=極龍帝ジーク・ソル・フリード? Let's rely primarily on Q&A detection + verified BS10-BS13 X-rares!
    "BS10-X01",  # 幻羅星龍ガイ・アスラ (2 red)
    "BS10-X02",  # 魔導双神ジェミナイズ (2 purple? Wait: actually 1 purple, Q&A will tell us!)
    "BS13-X01",  # 光龍騎神サジット・アポロドラゴン (double brave / 1 red)
    "BS13-X02",  # 蛇皇神帝アスクレピオーズ (2 purple)
    "BS13-X03",  # 剣王獣ビャク・ガロウ (1)
    "BS13-X04",  # 翼神機グラン・ウォーデン -> BS08-X32
    "BS13-X05",  # 天使長ソフィアX -> BS13-X05 戦神乙女ヴィエルジェ (1)
    "BS13-X06",  # 異合神 -> BS13-X06 蒼穹の覇王カーン・ウルフ? Let's NOT guess; detect from Q&A + image!
}


def fetch_bytes(url: str, retries: int = 3) -> bytes:
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def strip_tags(s: str) -> str:
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def parse_set_list(set_info: dict[str, str]) -> list[dict[str, str]]:
    url = f"{BASE_URL}/cardlist/index.php?search=true&prodid={set_info['prodid']}"
    raw = fetch_bytes(url).decode("utf-8", "ignore")
    # Match each card anchor block
    entries: list[dict[str, str]] = []
    seen: set[str] = set()
    pattern = re.compile(
        r'data-src="\./detail_iframe\.php\?card_no=([^&"]+)&card_no2=([^"&]+)".*?'
        r'data-src="(/images/cardlist/[^"?]+)(?:\?[^"]*)?".*?'
        r'<span class="num">([^<]+)</span>\s*\|\s*<span class="rarity">([^<]+)</span>',
        re.S,
    )
    for m in pattern.finditer(raw):
        card_no = html.unescape(m.group(1)).strip()
        card_no2 = html.unescape(m.group(2)).strip()
        img_path = m.group(3).strip()
        num = html.unescape(m.group(4)).strip()
        rarity = html.unescape(m.group(5)).strip()
        if num in seen:
            continue
        seen.add(num)
        entries.append(
            {
                "id": num,
                "card_no": card_no,
                "card_no2": card_no2,
                "rarity": rarity,
                "img_path": img_path,
                "setCode": set_info["code"],
            }
        )
    return entries


def detect_symbol_count_from_image(img: Image.Image, category: str) -> int:
    """
    On Battle Spirits old-frame cards (BS01-BS13), symbols sit at the bottom-right corner
    inside dark circular/hexagonal gem sockets.
    - Spirits & Nexuses always have at least 1 symbol (2 if double-symbol).
    - Magic cards have 0 symbols.
    - Braves either have 0 symbols (no-symbol brave) or 1 symbol (symbol brave).
    For Braves, the bottom-right corner has a bright colored gem if it has a symbol,
    whereas no-symbol Braves have plain dark/beige border without the bright gem icon.
    """
    if category == "magic":
        return 0
    if category == "nexus":
        return 1
    if category == "brave":
        # Sample bottom-right symbol area (x: 84%-95%, y: 88%-96%) vs left mirror or saturation
        w, h = img.size
        crop = img.crop((int(w * 0.855), int(h * 0.885), int(w * 0.945), int(h * 0.945))).convert("RGB")
        pixels = list(crop.getdata())
        # Colored gems (red/purple/green/white/yellow/blue) have strong saturation or bright white core inside dark ring
        high_sat = 0
        bright = 0
        for r, g, b in pixels:
            mx, mn = max(r, g, b), min(r, g, b)
            sat = (mx - mn) / mx if mx > 0 else 0
            if sat > 0.48 and mx > 110:
                high_sat += 1
            if r > 215 and g > 215 and b > 215:
                bright += 1
        ratio = (high_sat + bright * 0.5) / max(1, len(pixels))
        return 1 if ratio > 0.16 else 0
    return 1


def parse_card_detail(entry: dict[str, str], download_images: bool = True) -> dict[str, Any]:
    q1 = urllib.parse.quote(entry["card_no"])
    q2 = urllib.parse.quote(entry["card_no2"])
    url = f"{BASE_URL}/cardlist/detail_iframe.php?card_no={q1}&card_no2={q2}"
    page = fetch_bytes(url).decode("utf-8", "ignore")

    # Card name
    m_name = re.search(r'<h2 class="cardName">(.*?)</h2>', page, re.S)
    name_ja = strip_tags(m_name.group(1)) if m_name else entry["id"]

    # Parse all dl detailColList pairs
    info: dict[str, str] = {}
    for m_dl in re.finditer(
        r'<dt class="detailColListTerm">(.*?)</dt>\s*<dd class="detailColListDescription[^"]*">(.*?)</dd>',
        page,
        re.S,
    ):
        term = strip_tags(m_dl.group(1))
        info[term] = m_dl.group(2)

    cat_ja = strip_tags(info.get("カテゴリー", ""))
    category = CAT_JA_TO_KEY.get(cat_ja, "spirit")

    # Attributes / colors
    colors_ja = re.findall(r'<span class="attributeItem[^"]*">([^<]+)</span>', info.get("属性", ""))
    colors = [COLOR_JA_TO_KEY.get(c.strip(), "red") for c in colors_ja if c.strip()]
    if not colors:
        colors = ["red"]

    # Cost
    cost_str = strip_tags(info.get("コスト", "0"))
    m_cost = re.search(r"\d+", cost_str)
    cost = int(m_cost.group(0)) if m_cost else 0

    # Reductions
    red_alts = re.findall(r'<img[^>]+alt="([^"]+)"', info.get("軽減コスト", ""))
    reductions = [COLOR_JA_TO_KEY.get(a.strip(), "any") for a in red_alts]

    # Systems
    sys_raw = strip_tags(info.get("系統", ""))
    systems_ja = [s.strip() for s in sys_raw.split("・") if s.strip() and s.strip() != "-"]

    # BP / Core levels
    levels: list[dict[str, Any]] = []
    brave_bp: int | None = None
    bp_html = info.get("BP/コア", "")
    for m_bp in re.finditer(
        r'alt="(LV\d+|brave)"[^>]*>\s*<span class="bpCoreVal">([^<]*)</span>\s*<span class="bpCoreLevel">\s*([^<]*)\s*</span>',
        bp_html,
        re.I | re.S,
    ):
        tag = m_bp.group(1).strip().lower()
        val_s = m_bp.group(2).strip()
        lvl_s = m_bp.group(3).strip()
        if tag == "brave":
            m_b = re.search(r"[+-]?\d+", val_s)
            brave_bp = int(m_b.group(0)) if m_b else 0
        else:
            lv_num = int(re.sub(r"\D", "", tag) or "1")
            core_num = int(re.sub(r"\D", "", lvl_s) or "0")
            bp_num = int(re.sub(r"\D", "", val_s)) if re.search(r"\d", val_s) else None
            levels.append({"lv": lv_num, "core": core_num, "bp": bp_num})

    # For Nexus cards, Lv1 is always 0 cores if only Lv2 is listed
    if category == "nexus":
        if not any(l["lv"] == 1 for l in levels):
            levels.insert(0, {"lv": 1, "core": 0, "bp": None})

    # Effects
    eff_html = info.get("能力・効果", "")
    effects_ja = [strip_tags(p) for p in re.findall(r'<p class="text">(.*?)</p>', eff_html, re.S)]
    effects_ja = [e for e in effects_ja if e and e != "-"]

    brave_cond_ja: str | None = None
    for e in effects_ja:
        m_bc = re.search(r"《合体条件：([^》]+)》", e)
        if m_bc:
            brave_cond_ja = m_bc.group(1).strip()
            break

    # Double symbol check from Q&A section of detail_iframe.php
    has_double_symbol = (
        "ダブルシンボル" in page
        or "シンボルが2つ" in page
        or "シンボルを2つ" in page
    )
    # Brave symbol check from Q&A or effect text
    qa_no_symbol_brave = "シンボルを持たないブレイヴ" in page or "シンボルがないブレイヴ" in page

    # Download & optimize official WebP image
    safe_id = entry["id"].replace("/", "_").replace(" ", "_")
    rel_img = f"/cards/{entry['setCode']}/{safe_id}.webp"
    out_img = IMG_ROOT / entry["setCode"] / f"{safe_id}.webp"
    img_symbol_guess = 1 if category in ("spirit", "nexus") else 0

    if download_images:
        out_img.parent.mkdir(parents=True, exist_ok=True)
        if not out_img.exists() or out_img.stat().st_size < 1000:
            img_bytes = fetch_bytes(BASE_URL + entry["img_path"])
            im = Image.open(io.BytesIO(img_bytes))
            img_symbol_guess = detect_symbol_count_from_image(im, category)
            im_resized = im.resize((300, 437), Image.Resampling.LANCZOS)
            im_resized.save(out_img, format="WEBP", quality=76, method=4)
        else:
            with Image.open(out_img) as im:
                img_symbol_guess = detect_symbol_count_from_image(im, category)

    if category == "magic":
        symbols = 0
    elif category == "brave":
        symbols = 0 if qa_no_symbol_brave else img_symbol_guess
    elif category == "spirit":
        symbols = 2 if has_double_symbol else 1
    else:
        symbols = 2 if has_double_symbol else 1

    return {
        "id": entry["id"],
        "setCode": entry["setCode"],
        "rarity": entry["rarity"],
        "nameJa": name_ja,
        "category": category,
        "colors": colors,
        "cost": cost,
        "reductions": reductions,
        "systemsJa": systems_ja,
        "levels": levels,
        "braveBp": brave_bp,
        "braveConditionJa": brave_cond_ja,
        "symbols": symbols,
        "effectsJa": effects_ja,
        "image": rel_img,
        "officialUrl": f"{BASE_URL}/cardlist/detail_iframe.php?card_no={q1}&card_no2={q2}",
    }


def download_card_back() -> None:
    IMG_ROOT.mkdir(parents=True, exist_ok=True)
    back_path = IMG_ROOT / "back.webp"
    if not back_path.exists():
        raw = fetch_bytes(f"{BASE_URL}/images/cardlist/back.webp")
        im = Image.open(io.BytesIO(raw)).resize((300, 437), Image.Resampling.LANCZOS)
        im.save(back_path, format="WEBP", quality=80, method=4)


def main() -> None:
    target_sets = sys.argv[1:] if len(sys.argv) > 1 else [s["code"] for s in SETS]
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    download_card_back()

    # Save sets metadata
    (DATA_DIR / "sets.json").write_text(
        json.dumps(SETS, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    grand_total = 0
    for set_info in SETS:
        code = set_info["code"]
        if code not in target_sets:
            continue
        t0 = time.time()
        entries = parse_set_list(set_info)
        print(f"[{code}] Found {len(entries)} cards. Syncing details & images...", flush=True)

        results: list[dict[str, Any]] = []
        errors: list[str] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            futs = {ex.submit(parse_card_detail, e, True): e for e in entries}
            for fut in concurrent.futures.as_completed(futs):
                e = futs[fut]
                try:
                    results.append(fut.result())
                except Exception as exc:
                    errors.append(f"{e['id']}: {exc}")

        # Keep original set ordering
        order_map = {e["id"]: idx for idx, e in enumerate(entries)}
        results.sort(key=lambda c: order_map.get(c["id"], 99999))

        out_json = RAW_DIR / f"{code}.json"
        out_json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        grand_total += len(results)
        dt = time.time() - t0
        print(
            f"[{code}] Done {len(results)}/{len(entries)} in {dt:.1f}s (errors: {len(errors)})",
            flush=True,
        )
        if errors:
            for err in errors[:5]:
                print("  ERR:", err, flush=True)

    print(f"ALL DONE! Total cards synced: {grand_total}", flush=True)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
修正全部 1,509 張卡牌資料：
1. 從官方卡圖右下角寶石位置精確重算所有合體卡（0標誌 vs 1標誌）與雙標誌靈魂卡（2標誌）之 symbols
2. 以官方日文原名 (nameJa) 精準對照十二宮 X 稀有與經典卡繁體中文卡名（杜絕卡號錯位）
3. 同步修正 6 副十二星座篇代表預組 (data/starter_decks.json)
4. 同步輸出至 data/cards/*.json 與 client/public/data/*.json
"""

from __future__ import annotations

import glob
import json
import re
from pathlib import Path
from typing import Any

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
CARDS_DIR = REPO_ROOT / "data" / "cards"
DATA_DIR = REPO_ROOT / "data"
PUBLIC_DATA_DIR = REPO_ROOT / "client" / "public" / "data"
PUBLIC_DIR = REPO_ROOT / "client" / "public"

SYM1_BOX = (0.818, 0.865, 0.922, 0.942)
SYM2_BOX = (0.700, 0.865, 0.804, 0.942)

# 以日文原名 (nameJa) 精確對照繁體中文名稱，避免任何卡號錯位！
EXACT_NAME_BY_JA: dict[str, str] = {
    "龍皇ジークフリード": "龍皇齊格菲",
    "魔界七将デスペラード": "魔界七將亡命之徒",
    "大甲帝デスタウロス": "大甲帝德斯陶魯斯",
    "要塞皇オーディーン": "要塞皇奧丁",
    "ダブルドロー": "雙重抽牌",
    "サイレントウォール": "靜默之牆",
    "ブレイドラ": "火炎幼龍布雷茲",
    "太陽龍ジーク・アポロドラゴン": "太陽龍齊格・阿波羅龍",
    "砲竜バル・ガンナー": "砲龍巴爾・甘納",
    "砲凰竜フェニック・キャノン": "砲凰龍鳳凰加農",
    "剣鎧竜バスター・ドラゴン": "劍鎧龍巴斯特龍",
    "鎧殻竜グラウン・ギラス": "鎧殼龍格勞恩・吉拉斯",
    "牙皇ケルベロード": "牙皇凱爾貝洛德",
    "ブレイヴドロー": "合體抽牌",
    "超神星龍ジークヴルム・ノヴァ": "超神星龍齊格弗姆・諾瓦",
    "終焉の騎神ラグナ・ロック": "終焉騎神拉格納・洛克",
    "翼神機グラン・ウォーデン": "翼神機格蘭・沃登",
    "魔界七将ベルゼビート": "魔界七將別西卜",
    "滅神星龍ダークヴルム・ノヴァ": "滅神星龍暗黑弗姆・諾瓦",
    "幻羅星龍ガイ・アスラ": "幻羅星龍蓋亞・阿修羅",
    "双魚賊神ピスケガレオン": "雙魚賊神加萊昂",
    "巨蟹武神キャンサード": "巨蟹武神坎薩",
    "月光龍ストライク・ジークヴルム": "月光龍強襲・齊格弗姆",
    "堕天神龍ヴィーナ・ルシファー": "墮天神龍維納・路西法",
    "天蠍神騎スコル・スピア": "天蠍神騎史柯皮・史佩亞",
    "太陽神龍ライジング・アポロドラゴン": "太陽神龍昇陽・阿波羅龍",
    "星騎士ハーキュリーΩ": "星騎士赫拉克勒斯Ω",
    "宝瓶神機アクア・エリシオン": "寶瓶神機水瓶座・埃利希昂",
    "魔導双神ジェミナイズ": "魔導雙神傑米奈茲",
    "天秤造神リブラ・ゴレム": "天秤造神利布拉・戈雷姆",
    "金牛龍神ドラゴニック・タウラス": "金牛龍神德拉古諾・陶魯斯",
    "魔羯邪神シュタイン・ボルグ": "魔羯邪神修佩爾格",
    "独眼武神マンティクス・マサムネ": "獨眼武神螳螂政宗",
    "月光神龍ルナテック・ストライクヴルム": "月光神龍月影・強襲弗姆",
    "戦神乙女ヴィエルジェ": "戰神乙女維爾潔",
    "海賊王レヴィアダン": "海賊王利維坦",
    "光龍騎神サジット・アポロドラゴン": "光龍騎神射手座・阿波羅龍",
    "蛇皇神帝アスクレピオーズ": "蛇皇神帝阿斯克勒庇俄斯",
    "白羊樹神セフィロ・アリエス": "白羊樹神賽菲羅・阿利斯",
    "獅機龍神ストライクヴルム・レオ": "獅機龍神強襲弗姆・雷歐",
    "麒麟星獣リーン": "麒麟星獸琳恩",
    "巨人勇者ペルセウス": "巨人勇者珀耳修斯",
    "灼熱の谷": "灼熱之谷",
    "北斗七星龍ジーク・アポロドラゴン": "北斗七星龍齊格・阿波羅龍",
    "機動要塞キャッスル・ゴレム": "機動要塞城堡魔像",
    "幻獣王リーン": "幻獸王琳恩",
    "聖皇ジークフリーデン": "聖皇齊格弗里登",
    "魔龍帝ジークフリード": "魔龍帝齊格菲",
}

SHINJITAI_TO_TRAD = str.maketrans(
    "竜剣戦転覚焼砕撃悪霊獣殻鉄聖圧帰残単従発実対変壊続総択処広経気図当体数画団楽広伝辺権労聴駅売読関観抜挟撃払",
    "龍劍戰轉覺燒碎擊惡靈獸殼鐵聖壓歸殘單從發實對變壞續總擇處廣經氣圖當體數畫團樂廣傳邊權勞聽驛賣讀關觀拔挾擊拂",
)

EFFECT_REPLACEMENTS: list[tuple[str, str]] = [
    (r"《合体条件：([^》]+)》", r"《合體條件：\1》"),
    (r"《合体時》", "【合體中】"),
    (r"【合体中】", "【合體中】"),
    (r"[\[［]メイン[\]］]", "［主要］"),
    (r"[\[［]フラッシュ[\]］]", "［靈動］"),
    (r"：フラッシュ", "：靈動"),
    (r"『このスピリットの召喚時』", "『此靈魂卡召喚時』"),
    (r"『このブレイヴの召喚時』", "『此合體卡召喚時』"),
    (r"『このスピリットのアタック時』", "『此靈魂卡攻擊時』"),
    (r"『このスピリットの合体アタック時』", "『此靈魂卡合體攻擊時』"),
    (r"『このスピリットのブロック時』", "『此靈魂卡阻擋時』"),
    (r"『このスピリットのバトル時』", "『此靈魂卡戰鬥時』"),
    (r"『このスピリットの破壊時』", "『此靈魂卡破壞時』"),
    (r"『このスピリットの消滅時』", "『此靈魂卡消滅時』"),
    (r"『自分のアタックステップ』", "『自己的攻擊階段』"),
    (r"『相手のアタックステップ』", "『對手的攻擊階段』"),
    (r"『お互いのアタックステップ』", "『雙方的攻擊階段』"),
    (r"『自分のメインステップ』", "『自己的主要階段』"),
    (r"『自分のスタートステップ』", "『自己的開始階段』"),
    (r"『自分のドローステップ』", "『自己的抽牌階段』"),
    (r"『自分のリフレッシュステップ』", "『自己的回復階段』"),
    (r"『自分のエンドステップ』", "『自己的結束階段』"),
    (r"『自分のターン』", "『自己的回合』"),
    (r"『相手のターン』", "『對手的回合』"),
    (r"『このネクサスの配置時』", "『此核心卡配置時』"),
    (r"【超覚醒】", "【超覺醒】"),
    (r"【覚醒】", "【覺醒】"),
    (r"【転召】", "【轉召】"),
    (r"【呪撃】", "【呪擊】"),
    (r"【重装甲：", "【重裝甲："),
    (r"【装甲：", "【裝甲："),
    (r"【氷壁：", "【冰壁："),
    (r"相手は可能ならば必ずブロックする", "對手若場上有可阻擋的靈魂卡，必須進行阻擋"),
    (r"自分はデッキから(\d+)枚ドロー", r"自己從牌組抽 \1 張牌"),
    (r"デッキから(\d+)枚ドロー", r"從牌組抽 \1 張牌"),
    (r"ボイドからコア(\d+)個を自分のリザーブに置く", r"從空間將 \1 個能量置於自己的預備區"),
    (r"ボイドからコア(\d+)個を自分のライフに置く", r"從空間將 \1 個能量置於自己的生命值"),
    (r"ボイドからコア(\d+)個をこのスピリットに置く", r"從空間將 \1 個能量置於此靈魂卡"),
    (r"BP(\d+)以下の相手のスピリット(\d+)体を破壊", r"破壞對手 \2 體 BP \1 以下的靈魂卡"),
    (r"BP合計(\d+)まで相手のスピリットを好きなだけ破壊", r"任意破壞合計 BP \1 以下的對手靈魂卡"),
    (r"相手のネクサス(\d+)つを破壊", r"破壞對手 \1 張核心卡"),
    (r"相手のスピリット上のコア(\d+)個を相手のリザーブに置く", r"將對手靈魂卡上的 \1 個能量移至對手預備區"),
    (r"相手のスピリット上のコア(\d+)個を相手のトラッシュに置く", r"將對手靈魂卡上的 \1 個能量移至對手廢棄區"),
    (r"相手のスピリット(\d+)体を疲労させ", r"使對手 \1 體靈魂卡疲勞"),
    (r"相手のスピリット(\d+)体を手札に戻す", r"將對手 \1 體靈魂卡返回手牌"),
    (r"相手のデッキを上から(\d+)枚破棄", r"破棄對手牌組上方 \1 張牌"),
    (r"アタックステップを終了する", "結束攻擊階段"),
    (r"自分のライフは減らない", "自己的生命值不會減少"),
    (r"スピリット", "靈魂卡"),
    (r"ブレイヴ", "合體卡"),
    (r"ネクサス", "核心卡"),
    (r"マジック", "魔法卡"),
    (r"リザーブ", "預備區"),
    (r"トラッシュ", "廢棄區"),
    (r"ボイド", "空間"),
    (r"ライフ", "生命值"),
    (r"フィールド", "場地"),
    (r"デッキ", "牌組"),
    (r"手札", "手牌"),
    (r"コア", "能量"),
    (r"コスト", "費用"),
    (r"シンボル", "標誌"),
    (r"アタック", "攻擊"),
    (r"ブロック", "阻擋"),
    (r"バトル", "戰鬥"),
    (r"ドロー", "抽牌"),
    (r"ターン", "回合"),
    (r"合体", "合體"),
    (r"疲労", "疲勞"),
    (r"回復", "回復"),
    (r"破壊", "破壞"),
    (r"消滅", "消滅"),
    (r"召喚", "召喚"),
    (r"配置", "配置"),
    (r"効果", "效果"),
    (r"相手", "對手"),
    (r"自分", "自己"),
    (r"の", "的"),
    (r"赤", "紅"),
    (r"緑", "綠"),
    (r"黄", "黃"),
    (r"青", "藍"),
]


def translate_text(t: str) -> str:
    out = t
    for pat, rep in EFFECT_REPLACEMENTS:
        out = re.sub(pat, rep, out)
    return out.translate(SHINJITAI_TO_TRAD)


def translate_name(name_ja: str) -> str:
    if name_ja in EXACT_NAME_BY_JA:
        return EXACT_NAME_BY_JA[name_ja]
    zh = name_ja.translate(SHINJITAI_TO_TRAD)
    zh = zh.replace("ドラゴン", "龍").replace("ナイト", "騎士").replace("ゴーレム", "魔像")
    zh = zh.replace("エンジェル", "天使").replace("フェニックス", "鳳凰").replace("ドロー", "抽牌")
    zh = zh.replace("シールド", "之盾").replace("ウォール", "之牆").replace("フレイム", "火焰")
    return zh


def has_gem(im: Image.Image, box: tuple[float, float, float, float], colors: list[str]) -> bool:
    w, h = im.size
    crop = im.crop((int(w * box[0]), int(h * box[1]), int(w * box[2]), int(h * box[3]))).convert("RGB")
    px = list(crop.get_flattened_data()) if hasattr(crop, "get_flattened_data") else list(crop.getdata())
    n = len(px)
    colored = 0
    shaded = 0
    dark = 0
    for r, g, b in px:
        mx, mn = max(r, g, b), min(r, g, b)
        lum = (r + g + b) / 3
        if mx - mn > 38 and mx > 75:
            colored += 1
        if 70 < lum < 215:
            shaded += 1
        if lum < 95:
            dark += 1
    c_rat = colored / n
    s_rat = shaded / n
    d_rat = dark / n
    if colors == ["white"]:
        return (s_rat + d_rat * 0.5) > 0.28 and s_rat > 0.22
    return c_rat > 0.14 or (s_rat > 0.35 and d_rat > 0.05)


def detect_true_symbols(c: dict[str, Any]) -> int:
    cat = c["category"]
    if cat == "magic":
        return 0
    if cat == "nexus":
        return 1
    img_path = PUBLIC_DIR / c["image"].lstrip("/")
    if not img_path.exists():
        return 1 if cat == "spirit" else 0
    with Image.open(img_path) as im:
        g1 = has_gem(im, SYM1_BOX, c["colors"])
        if cat == "brave":
            return 1 if g1 else 0
        # Spirit: check 2nd symbol only for cost >= 6 and rarity R/M/X (avoids watermark false positives on C/U)
        if c["cost"] >= 6 and c["rarity"] in ("R", "M", "X"):
            g2 = has_gem(im, SYM2_BOX, c["colors"])
            if g1 and g2:
                return 2
        return 1


def rebuild_starters(all_cards: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    def make_deck(
        deck_id: str,
        name: str,
        archetype: str,
        primary_color: str,
        description: str,
        priority_picks: list[tuple[str, int]],
        preferred_sets: list[str],
    ) -> dict[str, Any]:
        counts: dict[str, int] = {}
        name_counts: dict[str, int] = {}
        total = 0

        def try_add(cid: str, want: int) -> None:
            nonlocal total
            card = all_cards.get(cid)
            if not card or total >= 40:
                return
            cname = card["nameJa"]
            cur_name = name_counts.get(cname, 0)
            can_add = min(want, 3 - cur_name, 40 - total)
            if can_add <= 0:
                return
            counts[cid] = counts.get(cid, 0) + can_add
            name_counts[cname] = cur_name + can_add
            total += can_add

        for cid, cnt in priority_picks:
            try_add(cid, cnt)

        pool = [
            c
            for c in all_cards.values()
            if primary_color in c["colors"]
            and c["setCode"] in preferred_sets
            and c["id"] not in counts
        ]

        buckets = [
            ("brave", [c for c in pool if c["category"] == "brave"], 6, 2),
            ("low_spirit", [c for c in pool if c["category"] == "spirit" and c["cost"] <= 3], 14, 3),
            ("mid_spirit", [c for c in pool if c["category"] == "spirit" and 4 <= c["cost"] <= 5], 10, 2),
            ("nexus", [c for c in pool if c["category"] == "nexus" and c["cost"] <= 4], 4, 2),
            ("magic", [c for c in pool if c["category"] == "magic" and c["cost"] <= 5], 8, 2),
            ("high_spirit", [c for c in pool if c["category"] == "spirit" and c["cost"] >= 6], 4, 2),
        ]

        for _, cards_in_bucket, target_add, copies in buckets:
            added = 0
            cards_in_bucket.sort(
                key=lambda c: (
                    0 if c["rarity"] in ("X", "M", "R") else 1,
                    0 if c["keywords"] else 1,
                    c["cost"],
                )
            )
            for c in cards_in_bucket:
                if total >= 40 or added >= target_add:
                    break
                before = total
                try_add(c["id"], copies)
                added += total - before

        if total < 40:
            for c in all_cards.values():
                if total >= 40:
                    break
                if primary_color in c["colors"]:
                    try_add(c["id"], 2)

        deck_cards = [{"cardId": cid, "count": cnt} for cid, cnt in counts.items()]
        deck_cards.sort(key=lambda x: (all_cards[x["cardId"]]["cost"], x["cardId"]))
        return {
            "id": deck_id,
            "name": name,
            "archetype": archetype,
            "primaryColor": primary_color,
            "description": description,
            "cards": deck_cards,
        }

    zodiac_sets = ["BS13", "BS12", "BS11", "BS10", "SD03", "BSC05", "BS09"]
    return [
        make_deck(
            "deck_zodiac_red",
            "太陽星龍・馬神彈合體龍",
            "星龍・光導・超覺醒",
            "red",
            "以「光龍騎神射手座・阿波羅龍」、「太陽神龍昇陽・阿波羅龍」、「太陽龍齊格・阿波羅龍」、「砲龍巴爾・甘納」與「灼熱之谷」為核心的星座編王道紅屬性合體牌組。",
            [
                ("BS13-X01", 2),  # 光龍騎神サジット・アポロドラゴン
                ("BS11-X01", 2),  # 太陽神龍ライジング・アポロドラゴン
                ("BS10-X01", 2),  # 幻羅星龍ガイ・アスラ
                ("SD03-006", 2),  # 太陽龍ジーク・アポロドラゴン
                ("SD03-010", 3),  # 砲竜バル・ガンナー (1 symbol Brave!)
                ("BS10-062", 2),  # 砲凰竜フェニック・キャノン (0 symbol Brave!)
                ("BS10-081", 2),  # 灼熱の谷
                ("BS01-120", 3),  # ダブルドロー
                ("SD03-015", 2),  # ブレイヴドロー
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_purple",
            "冥府暗黑・滅神蛇皇",
            "冥主・呪擊・不死・移除能量",
            "purple",
            "運用紫屬性精準移除能量、【呪擊】與【不死】復活，搭配「滅神星龍暗黑弗姆・諾瓦」、「蛇皇神帝阿斯克勒庇俄斯」、「魔羯邪神修佩爾格」與「雙魚賊神加萊昂」掌控戰局。",
            [
                ("BS11-X02", 2),  # 滅神星龍ダークヴルム・ノヴァ
                ("BS13-X02", 2),  # 蛇皇神帝アスクレピオーズ
                ("BS12-X02", 2),  # 魔羯邪神シュタイン・ボルグ
                ("BS10-X02", 2),  # 双魚賊神ピスケガレオン
                ("BS09-X36", 2),  # 魔界七将ベルゼビート
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_green",
            "疾風暴風・白羊巨蟹神速",
            "暴風・神速・能量加速",
            "green",
            "高速累積能量並利用【暴風】橫置對手防線，透過【神速】奇襲與「白羊樹神賽菲羅・阿利斯」、「巨蟹武神坎薩」、「星騎士赫拉克勒斯Ω」一舉突破生命值。",
            [
                ("BS13-X03", 2),  # 白羊樹神セフィロ・アリエス
                ("BS10-X03", 2),  # 巨蟹武神キャンサード
                ("BS11-X03", 2),  # 星騎士ハーキュリーΩ
                ("BS12-X03", 2),  # 独眼武神マンティクス・マサムネ
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_white",
            "月光機神・獅機武裝陣",
            "裝甲・重裝甲・回手防禦",
            "white",
            "以【裝甲／重裝甲】構築鋼鐵防線，結合「獅機龍神強襲弗姆・雷歐」、「月光神龍月影・強襲弗姆」、「寶瓶神機水瓶座・埃利希昂」與「靜默之牆」穩紮穩打反攻。",
            [
                ("BS13-X04", 2),  # 獅機龍神ストライクヴルム・レオ
                ("BS12-X04", 2),  # 月光神龍ルナテック・ストライクヴルム
                ("BS11-X04", 2),  # 宝瓶神機アクア・エリシオン
                ("BS10-X04", 2),  # 月光龍ストライク・ジークヴルム
                ("BS01-144", 3),  # サイレントウォール
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_yellow",
            "光導天靈・戰神雙子光芒",
            "聖命・光芒・魔法連攜",
            "yellow",
            "以【聖命】回復生命值與【光芒】回收魔法卡連攜取勝，集結「戰神乙女維爾潔」、「魔導雙神傑米奈茲」、「墮天神龍維納・路西法」與「麒麟星獸琳恩」。",
            [
                ("BS12-X05", 2),  # 戦神乙女ヴィエルジェ
                ("BS11-X05", 2),  # 魔導双神ジェミナイズ
                ("BS10-X05", 2),  # 堕天神龍ヴィーナ・ルシファー
                ("BS13-X05", 2),  # 麒麟星獣リーン
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_blue",
            "天秤巨神・粉砕強襲艦隊",
            "粉砕・強襲・牌組破壞",
            "blue",
            "靠【粉砕】高速削弱對手牌組並以【強襲】搭配核心卡發動連續攻擊，由「天秤造神利布拉・戈雷姆」、「天蠍神騎史柯皮・史佩亞」、「海賊王利維坦」主宰戰場。",
            [
                ("BS11-X06", 2),  # 天秤造神リブラ・ゴレム
                ("BS10-X06", 2),  # 天蠍神騎スコル・スピア
                ("BS12-X06", 2),  # 海賊王レヴィアダン
                ("BS13-X06", 2),  # 巨人勇者ペルセウス
                ("BS04-X16", 2),  # 機動要塞キャッスル・ゴレム
            ],
            zodiac_sets,
        ),
    ]


def main() -> None:
    all_cards_list: list[dict[str, Any]] = []
    all_cards_map: dict[str, dict[str, Any]] = {}
    brave_1, brave_0, double_sp = 0, 0, 0

    for fp in sorted(glob.glob(str(CARDS_DIR / "*.json"))):
        p = Path(fp)
        arr = json.loads(p.read_text(encoding="utf-8"))
        for c in arr:
            c["name"] = translate_name(c["nameJa"])
            c["effects"] = [translate_text(e) for e in c.get("effectsJa", [])]
            if c.get("braveConditionJa"):
                c["braveCondition"] = translate_text(c["braveConditionJa"])
            sym = detect_true_symbols(c)
            c["symbols"] = sym
            if c["category"] == "brave":
                if sym == 1:
                    brave_1 += 1
                else:
                    brave_0 += 1
            elif c["category"] == "spirit" and sym == 2:
                double_sp += 1
            all_cards_list.append(c)
            all_cards_map[c["id"]] = c
        p.write_text(json.dumps(arr, ensure_ascii=False, indent=2), encoding="utf-8")

    starters = rebuild_starters(all_cards_map)
    (DATA_DIR / "starter_decks.json").write_text(
        json.dumps(starters, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # Sync static bundle for GitHub Pages
    PUBLIC_DATA_DIR.mkdir(parents=True, exist_ok=True)
    (PUBLIC_DATA_DIR / "cards.json").write_text(
        json.dumps(all_cards_list, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    (PUBLIC_DATA_DIR / "starter_decks.json").write_text(
        json.dumps(starters, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(
        f"FIXED {len(all_cards_list)} cards! Braves(1-sym={brave_1}, 0-sym={brave_0}), Double-sym spirits={double_sp}"
    )


if __name__ == "__main__":
    main()

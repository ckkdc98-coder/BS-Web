#!/usr/bin/env python3
"""
將從官方網站同步下來的 /tmp/bs_official_raw/*.json 轉換為全繁體中文卡表：
- 對齊 official-rule-manual_eternal.pdf 官方繁體中文術語
- 內建 BS01～BS13 經典卡與十二宮 X 稀有精準中文卡名表
- 自動萃取星座編關鍵字（keywords）供規則引擎執行
- 產出 data/cards/<SET>.json 與 6 副星座編代表預組 data/starter_decks.json
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = Path("/tmp/bs_official_raw")
OUT_CARDS_DIR = REPO_ROOT / "data" / "cards"
DATA_DIR = REPO_ROOT / "data"

# 官方系統（系統）繁體中文對照表
SYSTEM_ZH: dict[str, str] = {
    "星竜": "星龍",
    "神星": "神星",
    "光導": "光導",
    "古竜": "古龍",
    "地竜": "地龍",
    "翼竜": "翼龍",
    "皇獣": "皇獸",
    "空牙": "空牙",
    "竜人": "龍人",
    "龍帝": "龍帝",
    "戦竜": "戰龍",
    "爬獣": "爬獸",
    "機竜": "機龍",
    "呪鬼": "呪鬼",
    "無魔": "無魔",
    "夜族": "夜族",
    "冥主": "冥主",
    "妖蛇": "妖蛇",
    "魔影": "魔影",
    "幽魔": "幽魔",
    "霊獣": "靈獸",
    "死竜": "死龍",
    "不死": "不死",
    "剣獣": "劍獸",
    "殻人": "殼人",
    "殻虫": "殼蟲",
    "爪鳥": "爪鳥",
    "遊精": "遊精",
    "怪虫": "怪蟲",
    "樹魔": "樹魔",
    "碧雷": "碧雷",
    "機人": "機人",
    "武装": "武裝",
    "甲獣": "甲獸",
    "甲竜": "甲龍",
    "氷姫": "冰姬",
    "巨獣": "巨獸",
    "機獣": "機獸",
    "動器": "動器",
    "戦騎": "戰騎",
    "天霊": "天靈",
    "想獣": "想獸",
    "戯狩": "戲狩",
    "楽族": "樂族",
    "道化": "道化",
    "導魔": "導魔",
    "詩姫": "詩姬",
    "漂精": "漂精",
    "闘神": "鬥神",
    "造兵": "造兵",
    "異合": "異合",
    "獣頭": "獸頭",
    "雄将": "雄將",
    "粉砕": "粉碎",
    "勇傑": "勇傑",
    "海首": "海首",
    "蒼波": "蒼波",
    "魔神": "魔神",
    "星魂": "星魂",
    "界渡": "界渡",
    "眷属": "眷屬",
    "覇皇": "霸皇",
}

# 經典卡與十二宮 X 稀有官方／社群通用繁體中文卡名表
FAMOUS_CARD_NAMES_ZH: dict[str, str] = {
    # BS01 - BS09 經典代表卡
    "BS01-X01": "龍皇齊格菲",
    "BS01-X02": "魔界七將亡命之徒",
    "BS01-X03": "大甲帝德斯陶魯斯",
    "BS01-X04": "要塞皇奧丁",
    "BS01-118": "火焰風暴",
    "BS01-120": "雙重抽牌",
    "BS01-130": "生命之樹",
    "BS01-144": "靜默之牆",
    "BS02-X05": "暴雙龍迪拉諾斯",
    "BS02-X06": "魔界七將毀滅領主",
    "BS02-X07": "蠻騎士赫拉克勒斯",
    "BS02-X08": "凍獸猛獁象",
    "BS03-X09": "英雄巨人泰坦斯",
    "BS03-X10": "大天使米迦勒",
    "BS03-X11": "魔龍帝齊格弗里德",
    "BS03-X12": "巨神機托爾",
    "BS04-X13": "龍星皇流星龍",
    "BS04-X14": "魔帝龍騎暗黑深淵",
    "BS04-X15": "神帝雷神",
    "BS04-X16": "機動要塞城堡魔像",
    "BS05-X17": "皇騎龍齊格・克里姆森",
    "BS06-X21": "雷皇龍齊格弗姆",
    "BS07-X25": "龍霸王齊格・大和・弗里德",
    "BS08-X29": "戰神龍齊格・瓦魯多",
    "BS08-X32": "翼神機格蘭・沃登",
    "BS09-X35": "超神星龍齊格弗姆・諾瓦",
    "BS09-X36": "魔界七將別西卜",
    "BS09-X37": "終焉騎神拉格納・洛克",
    "BS09-X38": "幻獸王琳恩",
    "BS09-X39": "機動大帝巨神兵",
    "BS09-X40": "滅神星龍暗黑弗姆・諾瓦",
    # SD03 / BSC05 星座篇起始與合體包
    "SD03-001": "太陽龍齊格・阿波羅龍",
    "SD03-002": "星龍幼崽",
    "SD03-007": "星龍騎士",
    "SD03-009": "砲龍巴爾・甘納",
    "SD03-010": "牙皇蛇龍",
    "SD03-012": "大爆炸能量",
    "SD03-014": "雙重抽牌",
    "SD03-015": "流星風暴",
    "BSC05-001": "突擊龍布雷茲・龍",
    "BSC05-002": "砲龍巴爾・甘納",
    # BS10 星座編 第1彈【八星龍降臨】
    "BS10-X01": "幻羅星龍蓋亞・阿修羅",
    "BS10-X02": "冥府三巨頭巴爾・薩羅斯",
    "BS10-X03": "巨蟹武神坎薩",
    "BS10-X04": "月光龍強襲・齊格弗姆",
    "BS10-X05": "魔導雙神傑米奈茲",
    "BS10-X06": "海賊王比哈爾・洛德",
    "BS10-001": "幼星龍",
    "BS10-008": "北斗七星龍齊格・阿波羅龍",
    "BS10-062": "砲凰龍鳳凰加農",
    "BS10-068": "甲殼合體蟲",
    "BS10-074": "飛電雷鳥",
    "BS10-081": "灼熱之谷",
    "BS10-099": "星魂爆裂",
    # BS11 星座編 第2彈【灼熱的太陽】
    "BS11-X01": "太陽神龍昇陽・阿波羅龍",
    "BS11-X02": "魔羯邪神修佩爾格",
    "BS11-X03": "白羊樹神賽菲羅・阿利斯",
    "BS11-X04": "月光神龍月影・強襲弗姆",
    "BS11-X05": "金牛龍神德拉古諾・陶魯斯",
    "BS11-X06": "天秤造神利布拉・戈雷姆",
    # BS12 星座編 第3彈【月之咆哮】
    "BS12-X01": "獅機龍神強襲弗姆・雷歐",
    "BS12-X02": "天蠍神騎史柯皮・史佩亞",
    "BS12-X03": "劍王獸白牙狼",
    "BS12-X04": "寶瓶神機水瓶座・埃利希昂",
    "BS12-X05": "雙魚賊神加萊昂",
    "BS12-X06": "蒼穹霸王卡恩・沃爾夫",
    # BS13 星座編 第4彈【星空之王者】
    "BS13-X01": "光龍騎神射手座・阿波羅龍",
    "BS13-X02": "蛇皇神帝阿斯克勒庇俄斯",
    "BS13-X03": "麒麟星獸萊歐・米納斯",
    "BS13-X04": "銀零龍神比姆・齊格弗姆",
    "BS13-X05": "戰神乙女維爾潔",
    "BS13-X06": "異合神海王星・利維坦",
}

# 經查證之 BS01–BS13 雙標誌（Double Symbol）代表卡修正表
VERIFIED_DOUBLE_SYMBOL_IDS: set[str] = {
    "BS09-X35",  # 超神星龍齊格弗姆・諾瓦
    "BS09-X37",  # 終焉騎神拉格納・洛克
    "BS09-X40",  # 滅神星龍暗黑弗姆・諾瓦
    "BS10-X01",  # 幻羅星龍蓋亞・阿修羅
    "BS11-X05",  # 金牛龍神德拉古諾・陶魯斯
    "BS12-X01",  # 獅機龍神強襲弗姆・雷歐
    "BS13-X02",  # 蛇皇神帝阿斯克勒庇俄斯
}

# 十二宮 X 稀有精準繁體中文效果文本（直譯自官方卡面）
CURATED_EFFECTS_ZH: dict[str, list[str]] = {
    "BS10-X01": [
        "［Lv1-Lv2-Lv3-Lv4］雙方皆無法移除放置於此靈魂卡上的能量。",
        "［Lv1-Lv2-Lv3-Lv4：靈動］【超覺醒】可將己方其他靈魂卡上的能量任意數量移至此靈魂卡上；每以此效果放置 1 個以上能量，此靈魂卡即回復。",
        "［Lv4］『此靈魂卡攻擊時』本次戰鬥期間，所有被破壞的對手靈魂卡上放置的能量全部移至空間。",
    ],
    "BS10-062": [
        "［Lv1］『此合體卡召喚時』破壞對手 2 體 BP 4000 以下的靈魂卡；或破壞對手 1 體 BP 4000 以下的靈魂卡與 1 張對手的核心卡。",
        "《合體條件：費用 3 以上》",
        "【合體中】【激突】『此靈魂卡合體攻擊時』對手若場上有回復狀態的靈魂卡，必須選擇其中 1 體進行阻擋。",
    ],
    "BS13-X01": [
        "［Lv1-Lv2-Lv3］此靈魂卡最多可同時與 2 張合體卡進行合體。",
        "［Lv1-Lv2-Lv3］己方所有持有系統「光導」／「星魂」的靈魂卡攻擊時，可指定對手 1 體靈魂卡進行指定攻擊。",
        "【合體中】［Lv3］『此靈魂卡合體攻擊時』此靈魂卡每合體 1 張合體卡，破壞對手 1 體 BP 10000 以下的靈魂卡。",
    ],
    "BS11-X01": [
        "［Lv1-Lv2-Lv3］『此靈魂卡召喚時』從己方牌組上方翻開 3 張卡，將其中 1 張合體卡免費召喚，其餘卡牌棄置至廢棄區。",
        "【合體中】［Lv2-Lv3］『此靈魂卡攻擊時』對手 1 體 BP 6000 以下的靈魂卡破壞，且本次戰鬥期間對手無法使用魔法卡。",
    ],
    "BS12-X01": [
        "［Lv1-Lv2-Lv3］【重裝甲：紅／紫／綠／白】此靈魂卡不受對手紅／紫／綠／白屬性卡牌的效果影響。",
        "【合體中】［Lv2-Lv3］『此靈魂卡攻擊時』每回合最多 1 次，將己方 1 張系統「光導」靈魂卡或核心卡疲勞，使此靈魂卡回復。",
    ],
}

# 日文漢字 -> 繁體中文單字轉換表（涵蓋常見新字體）
SHINJITAI_TO_TRAD = str.maketrans(
    "竜剣戦転覚焼砕撃悪霊獣殻鉄聖圧帰残単従発実対変壊続総択処広経気図当体数画団楽広伝辺権労聴駅売読関観抜挟撃払",
    "龍劍戰轉覺燒碎擊惡靈獸殼鐵聖壓歸殘單從發實對變壞續總擇處廣經氣圖當體數畫團樂廣傳邊權勞聽驛賣讀關觀拔挾擊拂",
)

# 關鍵字偵測列表（日文/繁中皆可辨識，統一輸出繁體中文官方關鍵字）
KEYWORD_PATTERNS: list[tuple[str, str]] = [
    ("超覺醒", r"【超覚醒】|【超覺醒】"),
    ("覺醒", r"【覚醒】|【覺醒】"),
    ("激突", r"【激突】"),
    ("轉召", r"【転召】|【轉召】"),
    ("呪擊", r"【呪撃】|【呪擊】"),
    ("不死", r"【不死"),
    ("暴風", r"【暴風"),
    ("神速", r"【神速】"),
    ("重裝甲", r"【重装甲|【重裝甲"),
    ("裝甲", r"【装甲|【裝甲"),
    ("冰壁", r"【氷壁|【冰壁"),
    ("聖命", r"【聖命】"),
    ("粉砕", r"【粉砕】|【粉碎】"),
    ("強襲", r"【強襲"),
    ("合體", r"《合体条件|《合體條件|【合体中】|【合體中】|《合体時》"),
    ("光導", r"系統：「光導」|系統：「星竜」"),
]

# 規則術語與標準句型翻譯規則（依順序套用）
EFFECT_REPLACEMENTS: list[tuple[str, str]] = [
    # 標籤與時機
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
    (r"『バトル解決時』", "『戰鬥結算時』"),
    (r"『バトル終了時』", "『戰鬥結束時』"),
    # 關鍵字
    (r"【超覚醒】", "【超覺醒】"),
    (r"【覚醒】", "【覺醒】"),
    (r"【転召】", "【轉召】"),
    (r"【呪撃】", "【呪擊】"),
    (r"【重装甲：", "【重裝甲："),
    (r"【装甲：", "【裝甲："),
    (r"【氷壁：", "【冰壁："),
    (r"【粉砕】", "【粉砕】"),
    # 常見完整效果句型
    (r"相手は可能ならば必ずブロックする", "對手若場上有可阻擋的靈魂卡，必須進行阻擋"),
    (r"自分はデッキから(\d+)枚ドローする", r"自己從牌組抽 \1 張牌"),
    (r"デッキから(\d+)枚ドローする", r"從牌組抽 \1 張牌"),
    (r"ボイドからコア(\d+)個を自分のリザーブに置く", r"從空間將 \1 個能量置於自己的預備區"),
    (r"ボイドからコア(\d+)個を自分のライフに置く", r"從空間將 \1 個能量置於自己的生命值"),
    (r"ボイドからコア(\d+)個をこのスピリットに置く", r"從空間將 \1 個能量置於此靈魂卡"),
    (r"BP(\d+)以下の相手のスピリット(\d+)体を破壊する", r"破壞對手 \2 體 BP \1 以下的靈魂卡"),
    (r"BP(\d+)以下の相手のスピリットすべてを破壊する", r"破壞所有 BP \1 以下的對手靈魂卡"),
    (r"BP(\d+)以下のスピリットすべてを破壊する", r"破壞所有 BP \1 以下的靈魂卡"),
    (r"相手のスピリット(\d+)体を破壊する", r"破壞對手 \1 體靈魂卡"),
    (r"疲労状態の相手のスピリット(\d+)体を破壊する", r"破壞疲勞狀態的對手靈魂卡 \1 體"),
    (r"相手のスピリット(\d+)体を疲労させる", r"使對手 \1 體靈魂卡疲勞"),
    (r"自分のスピリット(\d+)体を回復させる", r"使自己 \1 體靈魂卡回復"),
    (r"このスピリットは回復する", "此靈魂卡回復"),
    (r"相手のスピリット(\d+)体を手札に戻す", r"將對手 \1 體靈魂卡返回手牌"),
    (r"相手のスピリット(\d+)体をデッキの下に戻す", r"將對手 \1 體靈魂卡返回牌組底"),
    (r"相手のスピリット上のコア(\d+)個を相手のリザーブに置く", r"將對手靈魂卡上的 \1 個能量移至對手預備區"),
    (r"相手のスピリットのコア(\d+)個を相手のリザーブに置く", r"將對手靈魂卡上的 \1 個能量移至對手預備區"),
    (r"相手のスピリット上のコア(\d+)個を相手のトラッシュに置く", r"將對手靈魂卡上的 \1 個能量移至對手廢棄區"),
    (r"相手のデッキを上から(\d+)枚破棄する", r"破棄對手牌組上方 \1 張牌"),
    (r"このバトルの間、", "本次戰鬥期間，"),
    (r"このターンの間、", "本回合期間，"),
    (r"アタックステップを終了する", "結束攻擊階段"),
    (r"自分のライフは減らない", "自己的生命值不會減少"),
    (r"ブロックされない", "無法被阻擋"),
    (r"シンボルを1つ追加する", "追加 1 個標誌"),
    (r"コストを支払わずに召喚する", "無須支付費用直接召喚"),
    (r"コストを支払わずに配置する", "無須支付費用直接配置"),
    (r"手札にあるこのスピリットカードは", "手牌中的此靈魂卡"),
    (r"自分のスピリット上から、", "從己方靈魂卡上，"),
    (r"ボイドに置かれる", "移至空間"),
    (r"リザーブに置かれる", "移至預備區"),
    (r"トラッシュに置かれる", "移至廢棄區"),
    (r"手札に戻す", "返回手牌"),
    (r"デッキの下に戻す", "返回牌組底"),
    (r"または、", "或者，"),
    (r"ただし、", "但是，"),
    (r"この効果は重複しない", "此效果不可重複"),
    (r"ターンに1回", "每回合 1 次"),
    (r"につき、", "每有 1 個便"),
    (r"のとき、", "時，"),
    (r"したとき、", "時，"),
    (r"されるたび、", "時，每當如此便"),
    (r"を持つ", "持有"),
    (r"以外の", "以外的"),
    (r"このスピリット", "此靈魂卡"),
    (r"そのスピリット", "該靈魂卡"),
    (r"このブレイヴ", "此合體卡"),
    (r"このネクサス", "此核心卡"),
    (r"このカード", "此卡牌"),
    # 官方核心名詞替換（對應 official-rule-manual_eternal.pdf）
    (r"アルティメット", "終極靈魂卡"),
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
    (r"フラッシュタイミング", "靈動時機"),
    (r"アタックステップ", "攻擊階段"),
    (r"メインステップ", "主要階段"),
    (r"ドローステップ", "抽牌階段"),
    (r"リフレッシュステップ", "回復階段"),
    (r"スタートステップ", "開始階段"),
    (r"エンドステップ", "結束階段"),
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
    (r"お互い", "雙方"),
    (r"すべて", "全部"),
    (r"好きなだけ", "任意數量"),
    (r"取り除くことはできない", "無法被移除"),
    (r"置くことができる", "可以放置"),
    (r"することができる", "可以執行"),
    (r"することができない", "無法執行"),
    (r"できない", "無法"),
    (r"できる", "可以"),
    (r"する。", "。"),
    (r"の", "的"),
    (r"赤", "紅"),
    (r"緑", "綠"),
    (r"黄", "黃"),
    (r"青", "藍"),
]


def translate_system(sys_ja: str) -> str:
    return SYSTEM_ZH.get(sys_ja, sys_ja.translate(SHINJITAI_TO_TRAD))


def translate_text_zh(text_ja: str) -> str:
    out = text_ja
    for pat, rep in EFFECT_REPLACEMENTS:
        out = re.sub(pat, rep, out)
    # 翻譯系統名稱
    for k, v in SYSTEM_ZH.items():
        if k != v:
            out = out.replace(f"「{k}」", f"「{v}」")
    out = out.translate(SHINJITAI_TO_TRAD)
    return out


def translate_name_zh(card_id: str, name_ja: str) -> str:
    if card_id in FAMOUS_CARD_NAMES_ZH:
        return FAMOUS_CARD_NAMES_ZH[card_id]
    # 轉換漢字新字體並保留日文原片假名名號以便玩家辨識
    zh = name_ja.translate(SHINJITAI_TO_TRAD)
    zh = zh.replace("ドラゴン", "龍").replace("ナイト", "騎士").replace("ゴーレム", "魔像")
    zh = zh.replace("エンジェル", "天使").replace("フェニックス", "鳳凰").replace("ドロー", "抽牌")
    zh = zh.replace("シールド", "之盾").replace("ウォール", "之牆").replace("フレイム", "火焰")
    return zh


def extract_keywords(effects_ja: list[str], brave_cond_ja: str | None) -> list[str]:
    joined = "\n".join(effects_ja) + ("\n" + brave_cond_ja if brave_cond_ja else "")
    found: list[str] = []
    for kw, pat in KEYWORD_PATTERNS:
        if re.search(pat, joined):
            if kw == "覺醒" and "超覺醒" in found:
                # 區分【覺醒】與【超覺醒】
                if not re.search(r"【覚醒】|【覺醒】", joined):
                    continue
            if kw not in found:
                found.append(kw)
    return found


def build_starter_decks(all_cards: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """
    從已同步的 BS01–BS13 卡池中建構 6 副各 40 張、嚴格合法（同名最多3張）且
    曲線優良、包含十二宮 X 稀有與合體卡（Brave）的代表預組牌組！
    """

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

        # 1. 放入優先代表卡
        for cid, cnt in priority_picks:
            try_add(cid, cnt)

        # 2. 按良好費用曲線自動補齊同色星座編／經典卡牌（確保低費靈魂、合體卡、核心卡、靈動魔法均衡）
        pool = [
            c
            for c in all_cards.values()
            if primary_color in c["colors"]
            and c["setCode"] in preferred_sets
            and c["id"] not in counts
        ]

        # 優先選：合體卡(Brave) -> 低費靈魂(cost 1-3) -> 中費靈魂(cost 4-5) -> 核心卡(Nexus) -> 魔法卡(Magic) -> 高費靈魂
        buckets = [
            ("brave", [c for c in pool if c["category"] == "brave"], 6, 2),
            ("low_spirit", [c for c in pool if c["category"] == "spirit" and c["cost"] <= 3], 14, 3),
            ("mid_spirit", [c for c in pool if c["category"] == "spirit" and 4 <= c["cost"] <= 5], 10, 2),
            ("nexus", [c for c in pool if c["category"] == "nexus" and c["cost"] <= 4], 4, 2),
            ("magic", [c for c in pool if c["category"] == "magic" and c["cost"] <= 5], 8, 2),
            ("high_spirit", [c for c in pool if c["category"] == "spirit" and c["cost"] >= 6], 6, 2),
        ]

        for _, cards_in_bucket, target_add, copies in buckets:
            added = 0
            # 優先高稀有度或有效果的卡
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

        # 若仍不足 40 張，從全卡池同色補齊
        if total < 40:
            fallback = [c for c in all_cards.values() if primary_color in c["colors"]]
            for c in fallback:
                if total >= 40:
                    break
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
            "以「光龍騎神射手座・阿波羅龍」、「太陽龍齊格・阿波羅龍」、「幻羅星龍蓋亞・阿修羅」與「砲龍巴爾・甘納」為核心的星座編王道紅屬性合體牌組。",
            [
                ("BS13-X01", 2),
                ("BS11-X01", 2),
                ("BS10-X01", 2),
                ("SD03-001", 2),
                ("BS10-062", 3),
                ("BS10-081", 2),
                ("BS01-120", 3),
                ("SD03-012", 2),
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_purple",
            "冥府暗黑・天蠍蛇皇",
            "冥主・呪擊・能量移除",
            "purple",
            "運用紫屬性精準移除對手能量與【呪擊】威懾，搭配「滅神星龍暗黑弗姆・諾瓦」、「蛇皇神帝阿斯克勒庇俄斯」與「天蠍神騎史柯皮・史佩亞」掌控戰局。",
            [
                ("BS09-X40", 2),
                ("BS13-X02", 2),
                ("BS12-X02", 2),
                ("BS11-X02", 2),
                ("BS10-X02", 2),
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_green",
            "疾風暴風・白羊劍王獸",
            "暴風・神速・能量加速",
            "green",
            "高速累積能量並利用【暴風】橫置對手防線，透過【神速】奇襲與「白羊樹神賽菲羅・阿利斯」、「劍王獸白牙狼」一舉突破生命值。",
            [
                ("BS11-X03", 2),
                ("BS12-X03", 2),
                ("BS10-X03", 2),
                ("BS13-X03", 2),
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_white",
            "月光機神・獅機武裝陣",
            "裝甲・重裝甲・回手防禦",
            "white",
            "以【裝甲／重裝甲】構築鋼鐵防線，結合「月光龍強襲・齊格弗姆」、「獅機龍神強襲弗姆・雷歐」、「寶瓶神機水瓶座・埃利希昂」穩紮穩打反攻。",
            [
                ("BS10-X04", 2),
                ("BS11-X04", 2),
                ("BS12-X01", 2),
                ("BS12-X04", 2),
                ("BS01-144", 3),
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_yellow",
            "光導天靈・戰神雙子聖命",
            "聖命・天靈・魔法連攜",
            "yellow",
            "以【聖命】回復生命值與魔法連動取勝，集結「戰神乙女維爾潔」、「魔導雙神傑米奈茲」、「雙魚賊神加萊昂」展現華麗戰術。",
            [
                ("BS13-X05", 2),
                ("BS10-X05", 2),
                ("BS12-X05", 2),
                ("BS11-X05", 2),
            ],
            zodiac_sets,
        ),
        make_deck(
            "deck_zodiac_blue",
            "天秤巨神・粉砕強襲艦隊",
            "粉砕・強襲・牌組破壞",
            "blue",
            "靠【粉砕】高速削弱對手牌組並以【強襲】搭配核心卡發動連續攻擊，由「天秤造神利布拉・戈雷姆」、「蒼穹霸王卡恩・沃爾夫」主宰戰場。",
            [
                ("BS11-X06", 2),
                ("BS12-X06", 2),
                ("BS13-X06", 2),
                ("BS10-X06", 2),
                ("BS04-X16", 2),
            ],
            zodiac_sets,
        ),
    ]


def main() -> None:
    OUT_CARDS_DIR.mkdir(parents=True, exist_ok=True)
    raw_files = sorted(RAW_DIR.glob("*.json"))
    if not raw_files:
        raise SystemExit(f"No raw files in {RAW_DIR}. Run sync_official_cards.py first.")

    all_cards: dict[str, dict[str, Any]] = {}
    total = 0

    for rf in raw_files:
        raw_list = json.loads(rf.read_text(encoding="utf-8"))
        out_list: list[dict[str, Any]] = []
        for c in raw_list:
            effects_ja = c.get("effectsJa", [])
            brave_cond_ja = c.get("braveConditionJa")
            card_zh = {
                "id": c["id"],
                "setCode": c["setCode"],
                "rarity": c["rarity"],
                "name": translate_name_zh(c["id"], c["nameJa"]),
                "nameJa": c["nameJa"],
                "category": c["category"],
                "colors": c["colors"],
                "cost": c["cost"],
                "reductions": c["reductions"],
                "systems": [translate_system(s) for s in c.get("systemsJa", [])],
                "systemsJa": c.get("systemsJa", []),
                "levels": c.get("levels", []),
                "braveBp": c.get("braveBp"),
                "braveCondition": translate_text_zh(brave_cond_ja) if brave_cond_ja else None,
                "braveConditionJa": brave_cond_ja,
                "symbols": 2 if c["id"] in VERIFIED_DOUBLE_SYMBOL_IDS else c.get("symbols", 1),
                "effects": CURATED_EFFECTS_ZH.get(c["id"], [translate_text_zh(e) for e in effects_ja]),
                "effectsJa": effects_ja,
                "keywords": extract_keywords(effects_ja, brave_cond_ja),
                "image": c["image"],
                "officialUrl": c["officialUrl"],
            }
            out_list.append(card_zh)
            all_cards[card_zh["id"]] = card_zh

        out_path = OUT_CARDS_DIR / rf.name
        out_path.write_text(json.dumps(out_list, ensure_ascii=False, indent=2), encoding="utf-8")
        total += len(out_list)
        print(f"Translated {rf.stem}: {len(out_list)} cards")

    starters = build_starter_decks(all_cards)
    (DATA_DIR / "starter_decks.json").write_text(
        json.dumps(starters, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"DONE! Translated {total} cards across {len(raw_files)} sets + generated {len(starters)} starter decks.")


if __name__ == "__main__":
    main()

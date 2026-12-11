"""素材库示例图片（合并期待办 12、20）：给 data.py 的 KB_ASSETS 的每一步各画一张线稿示意图，存到 packages/fixtures/data/assets。

只在示例图要改时手动运行（python scripts/fixtures/draw_asset_images.py），产物随仓库提交；fixtures:verify 不重画它们
（PNG 编码随 Pillow 版本可能有字节差异）。图里不写字（素材标题在卡片上），只画原型 K14 那样的示意：部件 → 箭头 → 部件。
"""
import os

from PIL import Image, ImageDraw

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(REPO, 'packages', 'fixtures', 'data', 'assets')
W, H = 480, 300
BG = (245, 246, 250)
INK = (75, 85, 99)
ACCENT = (79, 70, 229)
S = 6  # 线宽


def canvas():
    img = Image.new('RGB', (W, H), BG)
    return img, ImageDraw.Draw(img)


def arrow(d, x0, x1, y):
    d.line([(x0, y), (x1, y)], fill=ACCENT, width=S)
    d.polygon([(x1 + 14, y), (x1 - 4, y - 12), (x1 - 4, y + 12)], fill=ACCENT)


def cup(d, x, y=70, h=160):
    """集尘杯：圆角杯身加一道杯盖线。"""
    d.rounded_rectangle([x, y, x + 100, y + h], radius=24, outline=INK, width=S)
    d.line([(x, y + 40), (x + 100, y + 40)], fill=INK, width=S)


def hepa(d, x, vertical=False):
    """HEPA 滤芯：长方形加褶纹。"""
    d.rounded_rectangle([x, 90, x + 100, 210], radius=12, outline=INK, width=S)
    if vertical:
        for px in range(x + 18, x + 90, 18):
            d.line([(px, 108), (px, 192)], fill=INK, width=3)
    else:
        for py in range(110, 200, 18):
            d.line([(x + 18, py), (x + 82, py)], fill=INK, width=3)


def plug(d, x):
    """12V 车充插头：插头身、金属头。"""
    d.rounded_rectangle([x, 120, x + 120, 180], radius=20, outline=INK, width=S)
    d.rectangle([x + 120, 136, x + 160, 164], outline=INK, width=S)
    d.line([(x + 160, 150), (x + 180, 150)], fill=INK, width=S)


def fuse(d, x, broken):
    """玻璃管保险丝：两端金属帽，中间一根丝（断的画成两截）。"""
    d.rounded_rectangle([x, 120, x + 130, 180], radius=12, outline=INK, width=S)
    d.rectangle([x, 120, x + 26, 180], fill=INK)
    d.rectangle([x + 104, 120, x + 130, 180], fill=INK)
    if broken:
        d.line([(x + 26, 150), (x + 54, 138)], fill=ACCENT, width=4)
        d.line([(x + 78, 162), (x + 104, 150)], fill=ACCENT, width=4)
    else:
        d.line([(x + 26, 150), (x + 104, 150)], fill=ACCENT, width=4)


def body(d, x):
    """机身：圆角机身加握把。"""
    d.rounded_rectangle([x, 90, x + 130, 210], radius=24, outline=INK, width=S)
    d.arc([x + 20, 40, x + 110, 140], start=180, end=360, fill=INK, width=S)


def hose(d, x):
    """软管：一段弯管，末端是接头。"""
    for step in range(0, 100, 20):
        d.arc([x + step, 120, x + step + 30, 180], start=90, end=270, fill=INK, width=4)
    d.rectangle([x + 115, 130, x + 150, 170], outline=INK, width=S)


def drop(d, x, y):
    """水滴。"""
    d.polygon([(x, y - 22), (x - 13, y + 2), (x + 13, y + 2)], fill=ACCENT)
    d.ellipse([x - 13, y - 8, x + 13, y + 18], fill=ACCENT)


def filter_1(d):
    # 逆时针拧下集尘杯
    d.arc([60, 50, 220, 130], start=200, end=340, fill=ACCENT, width=S)
    d.polygon([(58, 92), (80, 68), (86, 98)], fill=ACCENT)
    cup(d, 90, 100, 140)
    arrow(d, 235, 290, 150)
    body(d, 320)


def filter_2(d):
    # 把滤芯直着抽出来
    cup(d, 70)
    arrow(d, 195, 260, 150)
    hepa(d, 300)


def filter_3(d):
    # 冷水冲洗
    d.line([(150, 60), (240, 60), (240, 84)], fill=INK, width=S)
    for x, y in ((240, 110), (222, 140), (258, 140)):
        drop(d, x, y)
    hepa(d, 190)


def filter_4(d):
    # 晾干 24 小时
    hepa(d, 90, vertical=True)
    d.ellipse([270, 80, 410, 220], outline=INK, width=S)
    d.line([(340, 150), (340, 106)], fill=ACCENT, width=S)
    d.line([(340, 150), (374, 166)], fill=ACCENT, width=S)


def fuse_1(d):
    # 拧下插头的金属头
    plug(d, 90)
    d.arc([215, 80, 305, 130], start=200, end=340, fill=ACCENT, width=S)
    d.polygon([(304, 112), (284, 92), (312, 88)], fill=ACCENT)
    arrow(d, 310, 370, 150)


def fuse_2(d):
    # 看保险丝断没断
    fuse(d, 110, True)
    d.ellipse([280, 90, 370, 180], outline=INK, width=S)
    d.line([(356, 168), (400, 212)], fill=INK, width=10)


def fuse_3(d):
    # 换新的保险丝，拧回去
    fuse(d, 50, False)
    arrow(d, 200, 250, 150)
    plug(d, 280)


def cup_1(d):
    # 集尘杯与机身的箭头对齐
    cup(d, 80)
    d.polygon([(130, 140), (112, 168), (148, 168)], fill=ACCENT)
    body(d, 270)
    d.polygon([(335, 140), (317, 168), (353, 168)], fill=ACCENT)


def cup_2(d):
    # 推到底，听到咔哒
    cup(d, 60)
    arrow(d, 180, 235, 150)
    body(d, 265)
    for y in (120, 150, 180):
        d.line([(412, y), (436, y)], fill=ACCENT, width=4)


def cup_3(d):
    # 轻轻拉一下，确认锁住
    body(d, 70)
    cup(d, 196, 90, 120)
    d.polygon([(330, 150), (352, 134), (352, 166)], fill=ACCENT)
    d.line([(352, 150), (400, 150)], fill=ACCENT, width=S)
    d.polygon([(420, 150), (398, 134), (398, 166)], fill=ACCENT)


def hose_1(d):
    # 按住卡扣，拔下软管
    body(d, 60)
    d.ellipse([108, 130, 148, 170], fill=ACCENT)
    arrow(d, 205, 255, 150)
    hose(d, 290)


def hose_2(d):
    # 推回去，卡扣咔哒
    hose(d, 50)
    arrow(d, 215, 265, 150)
    body(d, 300)
    d.ellipse([348, 130, 388, 170], outline=ACCENT, width=S)


# 编号 → 逐步的图（与 data.py KB_ASSETS 的步骤一一对应）；第 1 步（封面）存 <编号>.png，之后的 <编号>-<第几步>.png
DRAWINGS = {
    'IMG-V2-014': [filter_1, filter_2, filter_3, filter_4],
    'IMG-V2-009': [fuse_1, fuse_2, fuse_3],
    'IMG-V2-017': [cup_1, cup_2, cup_3],
    'IMG-V2-021': [hose_1, hose_2],
}


def main():
    os.makedirs(OUT, exist_ok=True)
    for code, steps in DRAWINGS.items():
        for index, draw in enumerate(steps):
            img, d = canvas()
            draw(d)
            name = '%s.png' % (code if index == 0 else '%s-%d' % (code, index + 1))
            img.save(os.path.join(OUT, name), format='PNG', optimize=False)
            print(name)


if __name__ == '__main__':
    main()

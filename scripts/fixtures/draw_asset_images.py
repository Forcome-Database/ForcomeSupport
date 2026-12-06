"""素材库示例图片（合并期待办 12）：给 data.py 的 KB_ASSETS 各画一张线稿示意图，存到 packages/fixtures/data/assets/<编号>.png。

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


def filter_care(d):
    # 滤芯（带横纹的长方形）→ 水滴 → 晾干的滤芯
    d.rounded_rectangle([70, 80, 170, 220], radius=12, outline=INK, width=S)
    for y in range(102, 210, 18):
        d.line([(88, y), (152, y)], fill=INK, width=3)
    arrow(d, 195, 260, 150)
    d.rounded_rectangle([300, 95, 400, 205], radius=12, outline=INK, width=S)
    for x in range(318, 390, 18):
        d.line([(x, 112), (x, 190)], fill=INK, width=3)
    d.ellipse([388, 70, 412, 94], outline=ACCENT, width=4)


def fuse_check(d):
    # 车充插头 → 保险丝（两端金属帽的玻璃管）
    d.rounded_rectangle([50, 125, 170, 175], radius=20, outline=INK, width=S)
    d.rectangle([170, 138, 205, 162], outline=INK, width=S)
    d.line([(205, 150), (225, 150)], fill=INK, width=S)
    arrow(d, 240, 300, 150)
    d.rounded_rectangle([330, 125, 440, 175], radius=10, outline=INK, width=S)
    d.rectangle([330, 125, 352, 175], fill=INK)
    d.rectangle([418, 125, 440, 175], fill=INK)
    d.line([(352, 150), (418, 150)], fill=ACCENT, width=3)


def dust_cup(d):
    # 集尘杯与机身各一个箭头标记，对齐后卡紧
    d.rounded_rectangle([70, 70, 170, 230], radius=24, outline=INK, width=S)
    d.polygon([(120, 100), (106, 122), (134, 122)], fill=ACCENT)
    arrow(d, 195, 260, 150)
    d.rounded_rectangle([300, 70, 400, 230], radius=24, outline=INK, width=S)
    d.line([(300, 150), (400, 150)], fill=INK, width=S)
    d.polygon([(350, 100), (336, 122), (364, 122)], fill=ACCENT)
    d.line([(410, 140), (430, 140)], fill=ACCENT, width=4)
    d.line([(410, 160), (430, 160)], fill=ACCENT, width=4)


def hose(d):
    # 软管（弧线）→ 接口卡扣
    d.arc([40, 90, 200, 250], start=180, end=300, fill=INK, width=S)
    d.line([(160, 110), (200, 110)], fill=INK, width=S)
    arrow(d, 215, 270, 150)
    d.rounded_rectangle([310, 110, 430, 190], radius=14, outline=INK, width=S)
    d.ellipse([350, 130, 390, 170], outline=INK, width=S)
    d.line([(370, 110), (370, 92)], fill=ACCENT, width=S)


DRAWINGS = {
    'IMG-V2-014': filter_care,
    'IMG-V2-009': fuse_check,
    'IMG-V2-017': dust_cup,
    'IMG-V2-021': hose,
}


def main():
    os.makedirs(OUT, exist_ok=True)
    for code, draw in DRAWINGS.items():
        img, d = canvas()
        draw(d)
        path = os.path.join(OUT, '%s.png' % code)
        img.save(path, format='PNG', optimize=False)
        print(path)


if __name__ == '__main__':
    main()

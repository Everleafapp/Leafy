#!/usr/bin/env python3
"""
outline.py: turns the wordmarks into outlines, so the brand SVGs need no font installed.

  LEAFY     Big Shoulders Stencil, weight 800, tracking 0.06 em   (the agent's wordmark)
  EVERLEAF  Big Shoulders Stencil, weight 800, tracking 0.06 em   (the product family)

Writes brand/build/type-paths.json: for each word, one SVG path in font units (y down, baseline at 0),
its advance width, cap height and units per em. make.mjs reads that file; run this only when a word
or the font changes. Needs fontTools and brotli (pip install fonttools brotli), which are not part of
the app: the result is committed.

  python3 brand/build/outline.py
"""
import json
import os
import sys

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, "..", "..", "desktop", "src", "renderer", "fonts")
STENCIL = os.path.join(FONTS, "big-shoulders-stencil-latin.woff2")
WORDS = {"LEAFY": (STENCIL, 800, 0.06), "EVERLEAF": (STENCIL, 800, 0.06)}


def outline(path, weight, tracking, text):
    font = TTFont(path)
    if "fvar" in font:
        font = instantiateVariableFont(font, {"wght": weight})
    upem = font["head"].unitsPerEm
    cmap = font.getBestCmap()
    glyphs = font.getGlyphSet()
    hmtx = font["hmtx"]
    cap = getattr(font["OS/2"], "sCapHeight", 0) or int(upem * 0.7)
    pen = SVGPathPen(glyphs)
    x = 0.0
    for i, ch in enumerate(text):
        name = cmap[ord(ch)]
        # y up in the font, y down in SVG: flip around the baseline, move to the pen position.
        glyphs[name].draw(TransformPen(pen, (1, 0, 0, -1, x, 0)))
        x += hmtx[name][0]
        if i < len(text) - 1:
            x += tracking * upem
    return {"d": pen.getCommands(), "advance": round(x, 2), "capHeight": cap, "upem": upem, "weight": weight, "tracking": tracking}


def main():
    out = {word: outline(*spec, word) for word, spec in WORDS.items()}
    dest = os.path.join(HERE, "type-paths.json")
    with open(dest, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print("wrote", dest, ", ".join(f"{w} {v['advance']:.0f}u" for w, v in out.items()))


if __name__ == "__main__":
    sys.exit(main())

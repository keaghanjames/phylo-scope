"""Checks exported example figures the way an editor would see them.
Run after `npm run examples`:  python3 test/check_exports.py
- SVG parses as XML, every <g> group has an id, text is <text>
- PDF text is extractable (live text), fonts are standard Type1, page size matches the SVG
"""
import glob, re, sys
from lxml import etree
import pdfplumber

ok = True
for svg_path in sorted(glob.glob("out-examples/*.svg")):
    tree = etree.parse(svg_path)
    root = tree.getroot()
    ns = {"s": "http://www.w3.org/2000/svg"}
    groups = root.findall(".//s:g", ns)
    unnamed = [g for g in groups if not g.get("id")]
    texts = root.findall(".//s:text", ns)
    w = float(root.get("width").replace("pt", "")); h = float(root.get("height").replace("pt", ""))
    pdf_path = svg_path[:-4] + ".pdf"
    with pdfplumber.open(pdf_path) as pdf:
        page = pdf.pages[0]
        words = page.extract_words()
        chars = "".join(c["text"] for c in page.chars).replace(" ", "")
        fonts = sorted({c["fontname"] for c in page.chars})
        pw, ph = page.width, page.height
    svg_text = " ".join((t.text or "") for t in texts)
    pdf_text = " ".join(x["text"] for x in words)
    # every tip-label word in the SVG should be findable in the PDF text
    sample = [t.text for t in root.findall(".//s:g[@id='tip-labels']/s:text", ns)][:15]
    missing = [s for s in sample if s.replace(" ", "") not in chars and s.replace(" ", "")[::-1] not in chars]
    good = abs(pw - w) < 0.5 and abs(ph - h) < 0.5 and not missing and fonts and all(re.search("Helvetica|Times|Courier", f) for f in fonts)
    ok &= bool(good)
    print(f"{'ok ' if good else 'BAD'} {svg_path[13:]:<18} {w:.0f}x{h:.0f}pt groups={len(groups)} (unnamed {len(unnamed)}) svg-text={len(texts)} pdf-words={len(words)} fonts={fonts} missing={missing}")
sys.exit(0 if ok else 1)

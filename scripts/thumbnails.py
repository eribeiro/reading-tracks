#!/usr/bin/env python3
"""Extract a figure from a paper PDF and save it as a card thumbnail.

    python3 scripts/thumbnails.py PAPER_ID PAPER.pdf [--page N] [--bbox x0,y0,x1,y1]
    python3 scripts/thumbnails.py --batch DIR        # DIR holds <paper-id>.pdf files

The figure is picked automatically: on the first pages, the largest cluster of
raster images or vector drawings (usually the teaser figure) is rendered and
written to assets/thumbnails/<paper-id>.webp. `--page` (1-based) and `--bbox`
(PDF points, top-left origin) override the choice when it picks poorly. The
paper's `thumbnail:` field in data/papers.yaml is added if missing.

Requires PyMuPDF and Pillow (pip install pymupdf pillow). This is a curator
tool only; the site itself stays build-free and just loads the images.
"""
import argparse
import io
import re
import sys
from pathlib import Path

try:
    import fitz  # PyMuPDF
    from PIL import Image
except ImportError:
    print("ERROR: PyMuPDF and Pillow are required. Install with: pip install pymupdf pillow")
    sys.exit(2)

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "assets" / "thumbnails"
PAPERS = ROOT / "data" / "papers.yaml"
WIDTH = 640          # output width in pixels
SEARCH_PAGES = 4     # how many leading pages to search for a figure
MIN_WIDTH_FRAC = 0.25
MIN_AREA_FRAC = 0.03
NEAR = 30            # points; boxes closer than this are one figure
MAX_ASPECT = 5.0     # wider than this is a banner or rule, not a figure


def _area(r):
    return r.width * r.height


def _merge(boxes):
    boxes = [fitz.Rect(b) for b in boxes]
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                grown = fitz.Rect(a.x0 - NEAR, a.y0 - NEAR, a.x1 + NEAR, a.y1 + NEAR)
                if grown.intersects(b):
                    boxes[i] = a | b
                    del boxes[j]
                    merged = True
                    break
            if merged:
                break
    return boxes


def candidates(page):
    """Figure-sized regions on a page: raster images plus clustered drawings."""
    pr = page.rect
    raw = []
    for info in page.get_image_info():
        r = fitz.Rect(info["bbox"]) & pr
        if not r.is_empty:
            raw.append(r)
    try:
        raw += [fitz.Rect(r) & pr for r in page.cluster_drawings()]
    except Exception:
        pass
    # Drop scanned full-page rasters, running headers/footers, and rules
    # before merging, so they cannot swallow the real figure.
    raw = [
        r for r in raw
        if _area(r) < 0.85 * _area(pr)
        and r.y0 > 2 and r.y1 < pr.height - 2
        and r.width / max(r.height, 1) <= MAX_ASPECT * 4
    ]
    boxes = []
    for r in _merge(raw):
        banner = r.width / max(r.height, 1) > MAX_ASPECT
        page_edge = r.y0 <= 2 or r.y1 >= pr.height - 2  # running headers and footers
        if banner or page_edge or _area(r) >= 0.85 * _area(pr):
            continue
        if r.width >= MIN_WIDTH_FRAC * pr.width and _area(r) >= MIN_AREA_FRAC * _area(pr):
            boxes.append(r)
    return boxes


def pick(doc, page_no=None):
    pages = [page_no] if page_no is not None else range(min(SEARCH_PAGES, len(doc)))
    for n in pages:
        boxes = candidates(doc[n])
        if boxes:
            return n, max(boxes, key=lambda r: _area(r))
    return None, None


def render(page, rect):
    zoom = max(1.0, (WIDTH * 1.5) / rect.width)
    pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=rect, alpha=False)
    img = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")
    if img.width > WIDTH:
        img = img.resize((WIDTH, round(img.height * WIDTH / img.width)), Image.LANCZOS)
    return img


def link_yaml(paper_id, relpath):
    text = PAPERS.read_text(encoding="utf-8")
    m = re.search(r"(?ms)^  - id: " + re.escape(paper_id) + r"\n(.*?)(?=^  - id: |\Z)", text)
    if not m:
        print(f"  warning: paper id {paper_id!r} not found in data/papers.yaml")
        return
    block = m.group(0)
    if re.search(r"(?m)^    thumbnail:", block):
        return
    new = re.sub(r"(?m)^    links:", f"    thumbnail: {relpath}\n    links:", block, count=1)
    PAPERS.write_text(text[: m.start()] + new + text[m.end():], encoding="utf-8")


def make(paper_id, pdf, page=None, bbox=None):
    doc = fitz.open(pdf)
    if bbox:
        n = (page or 1) - 1
        rect = fitz.Rect(*bbox)
    else:
        n, rect = pick(doc, None if page is None else page - 1)
        if rect is None:
            print(f"{paper_id}: no figure found in the first {SEARCH_PAGES} pages; use --page/--bbox")
            return False
    img = render(doc[n], rect)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"{paper_id}.webp"
    img.save(out, "WEBP", quality=78, method=6)
    rel = out.relative_to(ROOT).as_posix()
    link_yaml(paper_id, rel)
    bb = ",".join(f"{v:.0f}" for v in rect)
    print(f"{paper_id}: page {n + 1}, bbox {bb} -> {rel} ({img.width}x{img.height})")
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paper_id", nargs="?")
    ap.add_argument("pdf", nargs="?")
    ap.add_argument("--page", type=int, help="1-based page to take the figure from")
    ap.add_argument("--bbox", help="x0,y0,x1,y1 in PDF points (top-left origin)")
    ap.add_argument("--batch", help="directory of <paper-id>.pdf files")
    args = ap.parse_args()
    if args.batch:
        failed = [p.stem for p in sorted(Path(args.batch).glob("*.pdf")) if not make(p.stem, p)]
        if failed:
            print("no thumbnail:", " ".join(failed))
        return
    if not (args.paper_id and args.pdf):
        ap.error("give PAPER_ID and PDF, or --batch DIR")
    bbox = [float(v) for v in args.bbox.split(",")] if args.bbox else None
    if not make(args.paper_id, args.pdf, args.page, bbox):
        sys.exit(1)


if __name__ == "__main__":
    main()

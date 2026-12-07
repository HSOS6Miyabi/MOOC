"""Generate synthetic office, image, and PDF test fixtures for the media worker."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn as docx_qn
from openpyxl import Workbook
from openpyxl.styles import Font
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Pt
from pypdf import PdfReader


FONT_NAME = "Noto Sans CJK SC"


def make_docx(path: Path) -> None:
    document = Document()
    paragraph = document.add_paragraph()
    run = paragraph.add_run("DOCX中文字体标记：课程资料转换测试")
    run.font.name = FONT_NAME
    run._element.get_or_add_rPr().rFonts.set(docx_qn("w:eastAsia"), FONT_NAME)
    document.save(path)


def make_pptx(path: Path) -> None:
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    shape = slide.shapes.add_textbox(914400, 914400, 7315200, 1828800)
    paragraph = shape.text_frame.paragraphs[0]
    paragraph.alignment = PP_ALIGN.CENTER
    run = paragraph.add_run()
    run.text = "PPTX中文字体标记：课程演示转换测试"
    run.font.name = FONT_NAME
    run.font.size = Pt(28)
    run.font.color.rgb = RGBColor(24, 54, 92)
    east_asia = OxmlElement("a:ea")
    east_asia.set("typeface", FONT_NAME)
    run._r.get_or_add_rPr().append(east_asia)
    presentation.save(path)


def make_xlsx(path: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "中文课程"
    sheet["A1"] = "XLSX中文字体标记：课程表格转换测试"
    sheet["A1"].font = Font(name=FONT_NAME, size=14)
    sheet["B1"] = 42
    sheet["A2"] = True
    sheet.column_dimensions["A"].width = 48

    experiment = workbook.create_sheet("实验数据")
    experiment["A1"] = "实验数据工作表"
    experiment["B1"] = 3.5
    experiment["C1"] = "界" * 320
    experiment["A2"] = "第二行"
    workbook.save(path)


def make_transparent_avif(path: Path) -> None:
    image = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
    drawing = ImageDraw.Draw(image)
    drawing.rectangle((12, 12, 35, 35), fill=(20, 115, 220, 255))
    image.save(path, format="AVIF", quality=95)


def make_fixtures(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    make_docx(output / "sample.docx")
    make_pptx(output / "sample.pptx")
    make_xlsx(output / "sample.xlsx")
    make_transparent_avif(output / "transparent.avif")
    (output / "invalid.docx").write_bytes(b"This is a synthetic invalid DOCX fixture.\n")
    manifest = {
        "docx": {"file": "sample.docx", "expected_text": "课程资料转换测试"},
        "pptx": {"file": "sample.pptx", "expected_text": "课程演示转换测试"},
        "xlsx": {"file": "sample.xlsx", "expected_text": "课程表格转换测试"},
        "image": {"file": "transparent.avif", "width": 48, "height": 48},
        "invalid_document": {"file": "invalid.docx"},
    }
    (output / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def check_pdf(path: Path, manifest_path: Path, kind: str) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected_text = manifest[kind]["expected_text"]
    reader = PdfReader(str(path))
    if not reader.pages:
        raise RuntimeError(f"PDF has no pages: {path}")
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    if expected_text not in text:
        raise RuntimeError(
            f"Expected text {expected_text!r} was not extracted from {path}; "
            f"extracted text was {text!r}"
        )
    print(f"PASS extracted Chinese text from {path.name}")

    fonts = collect_pdf_fonts(reader)
    matching = {
        name: embedded
        for name, embedded in fonts.items()
        if is_chinese_font_name(name)
    }
    if not matching:
        names = ", ".join(sorted(fonts)) or "no font resources found"
        raise RuntimeError(
            f"Chinese text was extracted, but the PDF has no Noto CJK or "
            f"Source Han font resource. Font names found: {names}"
        )
    not_embedded = sorted(name for name, embedded in matching.items() if not embedded)
    if not_embedded:
        raise RuntimeError(
            f"The PDF refers to CJK fonts that are not embedded: "
            f"{', '.join(not_embedded)}. All font names found: "
            f"{', '.join(sorted(fonts))}"
        )
    print(
        f"PASS embedded CJK PDF font resource(s): "
        f"{', '.join(sorted(matching))}"
    )


def collect_pdf_fonts(reader: PdfReader) -> dict[str, bool]:
    fonts: dict[str, bool] = {}
    font_file_keys = ("/FontFile", "/FontFile2", "/FontFile3")

    for page in reader.pages:
        resources = page.get("/Resources")
        if resources is None:
            continue
        resources = resources.get_object()
        font_dictionary = resources.get("/Font")
        if font_dictionary is None:
            continue
        font_dictionary = font_dictionary.get_object()

        for reference in font_dictionary.values():
            font = reference.get_object()
            names = [str(font.get("/BaseFont", "unknown"))]
            descriptors = []
            descriptor = font.get("/FontDescriptor")
            if descriptor is not None:
                descriptors.append(descriptor.get_object())

            descendants = font.get("/DescendantFonts", [])
            for descendant_reference in descendants:
                descendant = descendant_reference.get_object()
                names.append(str(descendant.get("/BaseFont", names[0])))
                descriptor = descendant.get("/FontDescriptor")
                if descriptor is not None:
                    descriptors.append(descriptor.get_object())

            embedded = any(
                descriptor.get(key) is not None
                for descriptor in descriptors
                for key in font_file_keys
            )
            for name in names:
                fonts[name] = fonts.get(name, False) or embedded

    return fonts


def is_chinese_font_name(name: str) -> bool:
    normalized = name.lstrip("/").casefold().replace(" ", "").replace("-", "")
    if "+" in normalized:
        normalized = normalized.split("+", 1)[1]
    return any(
        token in normalized
        for token in ("notosanscjk", "sourcehansans", "思源黑体")
    )


def check_avif(path: Path) -> None:
    with Image.open(path) as image:
        if image.format != "AVIF":
            raise RuntimeError(f"Expected AVIF, received {image.format!r}")
        alpha = image.convert("RGBA").getchannel("A")
        extrema = alpha.getextrema()
        if extrema[0] != 0 or extrema[1] != 255:
            raise RuntimeError(f"Expected transparent and opaque pixels, received {extrema}")
        if image.size != (48, 48):
            raise RuntimeError(f"Expected 48x48 image, received {image.size}")
    print(f"PASS AVIF keeps transparent pixels and 48x48 dimensions in {path.name}")


def main() -> None:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)

    build = subparsers.add_parser("build")
    build.add_argument("output", type=Path)

    pdf = subparsers.add_parser("check-pdf")
    pdf.add_argument("path", type=Path)
    pdf.add_argument("--manifest", type=Path, required=True)
    pdf.add_argument("--kind", choices=("docx", "pptx", "xlsx"), required=True)

    avif = subparsers.add_parser("check-avif")
    avif.add_argument("path", type=Path)

    args = parser.parse_args()
    if args.command == "build":
        make_fixtures(args.output)
        print(f"Created synthetic fixtures in {args.output}")
    elif args.command == "check-pdf":
        check_pdf(args.path, args.manifest, args.kind)
    elif args.command == "check-avif":
        check_avif(args.path)


if __name__ == "__main__":
    main()

"""Generate synthetic three-slide PPTX and legacy PPT PDF previews for the local browser test."""
import argparse
from pathlib import Path
import subprocess

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Inches, Pt


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("directory", type=Path)
parser.add_argument("--soffice", default="soffice")
args = parser.parse_args()
root = args.directory.resolve()
(root / "legacy-ppt").mkdir(parents=True, exist_ok=True)
(root / "legacy-pdf").mkdir(exist_ok=True)
presentation = Presentation()
presentation.slide_width = Inches(12)
presentation.slide_height = Inches(6.75)
for index, color in enumerate(((185, 44, 53), (24, 148, 102), (47, 93, 188)), 1):
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor(*color)
    shape = slide.shapes.add_textbox(Inches(1), Inches(1.45), Inches(10), Inches(2.2))
    heading = shape.text_frame.paragraphs[0].add_run()
    heading.text = f"SmartCourse Lab Slide {index}"
    heading.font.size = Pt(39)
    heading.font.bold = True
    heading.font.color.rgb = RGBColor(255, 255, 255)
    subtitle = shape.text_frame.add_paragraph().add_run()
    subtitle.text = "Synthetic 16:9 office document"
    subtitle.font.size = Pt(21)
    subtitle.font.color.rgb = RGBColor(230, 236, 250)
source = root / "sc-slides.pptx"
presentation.save(source)


def convert(kind, source, outdir):
    subprocess.run(
        [args.soffice, "-env:UserInstallation=" + (root / "lo-profile").as_uri(),
         "--headless", "--nologo", "--nodefault", "--norestore", "--convert-to", kind,
         "--outdir", str(outdir), str(source)],
        check=True, timeout=60, stdin=subprocess.DEVNULL,
    )


convert("pdf", source, root)
convert("ppt:MS PowerPoint 97", source, root / "legacy-ppt")
convert("pdf", root / "legacy-ppt" / "sc-slides.ppt", root / "legacy-pdf")

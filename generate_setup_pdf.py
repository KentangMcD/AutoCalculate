from pathlib import Path
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, Preformatted
from xml.sax.saxutils import escape


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "PANDUAN_SETUP_PYTHON.md"
OUTPUT = ROOT / "PANDUAN_SETUP_PYTHON.pdf"


def make_pdf():
    styles = getSampleStyleSheet()
    title = ParagraphStyle("GuideTitle", parent=styles["Title"], alignment=TA_CENTER, fontSize=18, leading=23, spaceAfter=12)
    h1 = ParagraphStyle("GuideH1", parent=styles["Heading1"], fontSize=14, leading=18, spaceBefore=10, spaceAfter=6)
    h2 = ParagraphStyle("GuideH2", parent=styles["Heading2"], fontSize=11, leading=14, spaceBefore=8, spaceAfter=4)
    body = ParagraphStyle("GuideBody", parent=styles["BodyText"], fontSize=9.5, leading=13, spaceAfter=5)
    bullet = ParagraphStyle("GuideBullet", parent=body, leftIndent=12, firstLineIndent=-8)
    code = ParagraphStyle("GuideCode", parent=styles["Code"], fontName="Courier", fontSize=7.5, leading=10, leftIndent=8, rightIndent=8, spaceBefore=3, spaceAfter=6)

    story = []
    first = True
    code_lines = []
    in_code = False
    for raw in SOURCE.read_text(encoding="utf-8").splitlines():
        line = raw.rstrip()
        if line.startswith("```"):
            if code_lines:
                story.append(Preformatted("\n".join(code_lines), code))
                code_lines = []
            in_code = not in_code
            continue
        if in_code:
            code_lines.append(line[4:] if line.startswith("    ") else line)
            continue
        if line.startswith("# "):
            story.append(Paragraph(escape(line[2:]), title if first else h1))
            first = False
        elif line.startswith("## "):
            story.append(Paragraph(escape(line[3:]), h1))
        elif line.startswith("### "):
            story.append(Paragraph(escape(line[4:]), h2))
        elif line.startswith("- "):
            story.append(Paragraph("• " + escape(line[2:]), bullet))
        elif line[:2].isdigit() and line[2:4] == ". ":
            story.append(Paragraph(escape(line), body))
        elif line:
            story.append(Paragraph(escape(line), body))
        else:
            story.append(Spacer(1, 2))

    doc = SimpleDocTemplate(str(OUTPUT), pagesize=A4, rightMargin=18 * mm, leftMargin=18 * mm, topMargin=16 * mm, bottomMargin=16 * mm, title="Panduan Create Sales Order")
    doc.build(story)


if __name__ == "__main__":
    make_pdf()
    print(OUTPUT)

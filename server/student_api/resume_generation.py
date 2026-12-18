import io
import re
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlparse
from xml.sax.saxutils import escape

import reportlab
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    HRFlowable,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


_FONT_DIRECTORY = Path(reportlab.__file__).parent / "fonts"
_BASE_FONT = "Helvetica"
_BOLD_FONT = "Helvetica-Bold"
_ITALIC_FONT = "Helvetica-Oblique"
_BOLD_ITALIC_FONT = "Helvetica-BoldOblique"

if all((_FONT_DIRECTORY / name).exists() for name in ("Vera.ttf", "VeraBd.ttf", "VeraIt.ttf", "VeraBI.ttf")):
    pdfmetrics.registerFont(TTFont("ResumeSans", str(_FONT_DIRECTORY / "Vera.ttf")))
    pdfmetrics.registerFont(TTFont("ResumeSans-Bold", str(_FONT_DIRECTORY / "VeraBd.ttf")))
    pdfmetrics.registerFont(TTFont("ResumeSans-Oblique", str(_FONT_DIRECTORY / "VeraIt.ttf")))
    pdfmetrics.registerFont(TTFont("ResumeSans-BoldOblique", str(_FONT_DIRECTORY / "VeraBI.ttf")))
    pdfmetrics.registerFontFamily(
        "ResumeSans",
        normal="ResumeSans",
        bold="ResumeSans-Bold",
        italic="ResumeSans-Oblique",
        boldItalic="ResumeSans-BoldOblique",
    )
    _BASE_FONT = "ResumeSans"
    _BOLD_FONT = "ResumeSans-Bold"
    _ITALIC_FONT = "ResumeSans-Oblique"
    _BOLD_ITALIC_FONT = "ResumeSans-BoldOblique"


_INK_PRIMARY = colors.HexColor("#1A2421")
_INK_SECONDARY = colors.HexColor("#4B5955")
_ACCENT = colors.HexColor("#235347")
_DIVIDER = colors.HexColor("#D2DCD7")
_RAW_OBJECT_RE = re.compile(r"^\s*(\[object\s+object\]|\{.*\})\s*$", re.IGNORECASE | re.DOTALL)


def _clean_text(value):
    if value is None or isinstance(value, (dict, list, tuple, set, bool)):
        return ""
    text = re.sub(r"\s+", " ", str(value)).strip()
    if not text or _RAW_OBJECT_RE.match(text):
        return ""
    return text


def _clean_multiline_text(value):
    if value is None or isinstance(value, (dict, list, tuple, set, bool)):
        return ""
    lines = []
    for raw_line in str(value).splitlines():
        cleaned = re.sub(r"\s+", " ", raw_line).strip()
        if cleaned and not _RAW_OBJECT_RE.match(cleaned):
            lines.append(cleaned)
    return "\n".join(lines)


def _safe_url(value):
    cleaned = _clean_text(value)
    if not cleaned:
        return ""
    candidate = cleaned if re.match(r"^https?://", cleaned, re.IGNORECASE) else f"https://{cleaned}"
    parsed = urlparse(candidate)
    if parsed.scheme in {"http", "https"} and parsed.netloc:
        return candidate
    return ""


def _display_url(url):
    cleaned = _clean_text(url)
    return re.sub(r"^https?://(www\.)?", "", cleaned, flags=re.IGNORECASE).rstrip("/")


def _format_resume_date(value):
    if isinstance(value, datetime):
        return value.strftime("%b %d, %Y")
    if isinstance(value, date):
        return value.strftime("%b %d, %Y")
    cleaned = _clean_text(value)
    if not cleaned:
        return ""
    try:
        parsed = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        return parsed.strftime("%b %d, %Y")
    except ValueError:
        return cleaned


def _norm_key(value):
    return re.sub(r"\s+", " ", value.strip().casefold())


def _extract_skills(raw_skills):
    if not isinstance(raw_skills, list):
        return []
    skills = []
    seen = set()
    for entry in raw_skills:
        if isinstance(entry, dict):
            name = _clean_text(entry.get("name"))
        elif isinstance(entry, str):
            name = _clean_text(entry)
        else:
            name = ""
        if not name:
            continue
        key = _norm_key(name)
        if key not in seen:
            seen.add(key)
            skills.append(name)
    return skills


def _extract_education(raw_education):
    if not isinstance(raw_education, list):
        return []
    items = []
    for entry in raw_education:
        if not isinstance(entry, dict):
            continue
        degree = _clean_text(entry.get("degree"))
        institution = _clean_text(entry.get("institution"))
        field_of_study = _clean_text(entry.get("fieldOfStudy"))
        start_year = _clean_text(entry.get("startYear"))
        end_year = _clean_text(entry.get("endYear"))
        is_current = entry.get("isCurrent") is True
        details = _clean_multiline_text(entry.get("academicDetails"))
        if not degree and not institution:
            continue
        if is_current:
            date_range = f"{start_year} – Present" if start_year else "Present"
        elif start_year and end_year:
            date_range = f"{start_year} – {end_year}"
        else:
            date_range = start_year or end_year
        items.append({
            "degree": degree,
            "institution": institution,
            "fieldOfStudy": field_of_study,
            "dateRange": date_range,
            "details": details,
        })
    return items


def _extract_projects(raw_projects):
    if not isinstance(raw_projects, list):
        return []
    items = []
    for entry in raw_projects:
        if not isinstance(entry, dict):
            continue
        title = _clean_text(entry.get("title"))
        if not title:
            continue
        role = _clean_text(entry.get("role"))
        completion_date = _clean_text(entry.get("completionDate"))
        description = _clean_multiline_text(entry.get("description"))
        raw_techs = entry.get("technologies")
        technologies = []
        seen_techs = set()
        if isinstance(raw_techs, list):
            for tech in raw_techs:
                cleaned_tech = _clean_text(tech)
                if cleaned_tech and _norm_key(cleaned_tech) not in seen_techs:
                    seen_techs.add(_norm_key(cleaned_tech))
                    technologies.append(cleaned_tech)
        links = []
        for label, field in (("GitHub", "githubUrl"), ("Live Demo", "liveUrl")):
            url = _safe_url(entry.get(field))
            if url:
                links.append((label, url))
        items.append({
            "title": title,
            "role": role,
            "completionDate": completion_date,
            "description": description,
            "technologies": technologies,
            "links": links,
        })
    return items


def _extract_experience(raw_experience):
    if not isinstance(raw_experience, list):
        return []
    items = []
    for entry in raw_experience:
        if not isinstance(entry, dict):
            continue
        position = _clean_text(entry.get("position"))
        organization = _clean_text(entry.get("organization"))
        employment_type = _clean_text(entry.get("employmentType"))
        start_date = _clean_text(entry.get("startDate"))
        end_date = _clean_text(entry.get("endDate"))
        is_current = entry.get("isCurrent") is True
        description = _clean_multiline_text(entry.get("description"))
        if not position and not organization:
            continue
        if is_current:
            date_range = f"{start_date} – Present" if start_date else "Present"
        elif start_date and end_date:
            date_range = f"{start_date} – {end_date}"
        else:
            date_range = start_date or end_date
        items.append({
            "position": position,
            "organization": organization,
            "employmentType": employment_type,
            "dateRange": date_range,
            "description": description,
        })
    return items


def _extract_courses_and_certifications(
    completed_courses=None,
    platform_certificates=None,
    external_certifications=None,
):
    entries = []
    certs_by_course_id = {}
    certs_by_name = {}
    used_cert_ids = set()

    for cert in platform_certificates or []:
        if not isinstance(cert, dict):
            continue
        course_id = _clean_text(cert.get("courseId") or cert.get("course_id"))
        course_name = _clean_text(cert.get("courseName") or cert.get("course_name"))
        if course_id and course_id not in certs_by_course_id:
            certs_by_course_id[course_id] = cert
        if course_name and _norm_key(course_name) not in certs_by_name:
            certs_by_name[_norm_key(course_name)] = cert

    seen_courses = set()
    for course in completed_courses or []:
        if not isinstance(course, dict):
            continue
        title = _clean_text(course.get("title") or course.get("name"))
        if not title:
            continue
        course_id = _clean_text(course.get("courseId") or course.get("_id") or course.get("id"))
        course_key = course_id or _norm_key(title)
        if course_key in seen_courses:
            continue
        seen_courses.add(course_key)

        matching_cert = certs_by_course_id.get(course_id) or certs_by_name.get(_norm_key(title))
        cert_id = ""
        completed_date = _format_resume_date(course.get("completedAt"))
        if matching_cert:
            cert_id = _clean_text(matching_cert.get("certificateId") or matching_cert.get("certificate_id"))
            if cert_id:
                used_cert_ids.add(cert_id)
            if not completed_date:
                completed_date = _format_resume_date(
                    matching_cert.get("completedAt") or matching_cert.get("issuedAt") or matching_cert.get("issued_at")
                )

        meta_parts = ["Completed Course"]
        if completed_date:
            meta_parts.append(f"Completed {completed_date}")
        if cert_id:
            meta_parts.append(f"Certificate ID: {cert_id}")
        entries.append({
            "title": title,
            "subtitle": "aiHustle LMS",
            "date": completed_date,
            "meta": "  •  ".join(meta_parts),
            "url": "",
        })

    for cert in platform_certificates or []:
        if not isinstance(cert, dict):
            continue
        cert_id = _clean_text(cert.get("certificateId") or cert.get("certificate_id"))
        course_name = _clean_text(cert.get("courseName") or cert.get("course_name"))
        if not course_name:
            continue
        if (cert_id and cert_id in used_cert_ids) or _norm_key(course_name) in {
            _norm_key(item["title"]) for item in entries
        }:
            continue
        issued_date = _format_resume_date(
            cert.get("completedAt") or cert.get("issuedAt") or cert.get("issued_at")
        )
        meta_parts = ["Verified Platform Certificate"]
        if cert_id:
            meta_parts.append(f"Certificate ID: {cert_id}")
        entries.append({
            "title": course_name,
            "subtitle": "aiHustle LMS",
            "date": issued_date,
            "meta": "  •  ".join(meta_parts),
            "url": "",
        })

    for cert in external_certifications or []:
        if not isinstance(cert, dict):
            continue
        name = _clean_text(cert.get("name"))
        if not name:
            continue
        issuer = _clean_text(cert.get("issuingOrganization"))
        issue_date = _format_resume_date(cert.get("issueDate"))
        credential_url = _safe_url(cert.get("credentialUrl"))
        entries.append({
            "title": name,
            "subtitle": issuer,
            "date": issue_date,
            "meta": "",
            "url": credential_url,
        })

    return entries


def build_resume_context(
    user,
    profile,
    *,
    completed_courses=None,
    platform_certificates=None,
):
    """Build sanitized, structured resume sections from actual student records."""
    user = user if isinstance(user, dict) else {}
    profile = profile if isinstance(profile, dict) else {}

    full_name = _clean_text(user.get("fullName") or user.get("name")) or "Student"
    headline = _clean_text(profile.get("headline") or user.get("headline"))
    email = _clean_text(user.get("email"))
    phone = _clean_text(profile.get("phone") or user.get("phone"))
    location = _clean_text(profile.get("location") or user.get("location"))
    summary = _clean_multiline_text(profile.get("bio") or user.get("bio"))

    social_links = profile.get("socialLinks") if isinstance(profile.get("socialLinks"), dict) else {}
    links = []
    for label, field in (
        ("LinkedIn", "linkedin"),
        ("GitHub", "github"),
        ("Portfolio", "portfolio"),
        ("Website", "other"),
    ):
        url = _safe_url(social_links.get(field))
        if url:
            links.append((label, url))

    return {
        "fullName": full_name,
        "headline": headline,
        "email": email,
        "phone": phone,
        "location": location,
        "links": links,
        "summary": summary,
        "skills": _extract_skills(profile.get("skills")),
        "education": _extract_education(profile.get("education")),
        "coursesAndCertifications": _extract_courses_and_certifications(
            completed_courses=completed_courses,
            platform_certificates=platform_certificates,
            external_certifications=profile.get("externalCertifications"),
        ),
        "projects": _extract_projects(profile.get("projects")),
        "experience": _extract_experience(profile.get("experience")),
    }


class _ResumeNumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        page_count = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            if page_count > 1:
                self._draw_page_footer(page_count)
            super().showPage()
        super().save()

    def _draw_page_footer(self, page_count):
        self.saveState()
        self.setFont(_BASE_FONT, 8.5)
        self.setFillColor(_INK_SECONDARY)
        self.drawRightString(
            A4[0] - 0.55 * inch,
            0.38 * inch,
            f"Page {self._pageNumber} of {page_count}",
        )
        self.restoreState()


def _section_header(title, styles):
    return [
        Spacer(1, 7),
        Paragraph(escape(title.upper()), styles["sectionHeading"]),
        HRFlowable(
            width="100%",
            thickness=0.75,
            color=_DIVIDER,
            spaceBefore=1,
            spaceAfter=6,
        ),
    ]


def _split_row(left_markup, right_text, usable_width, styles):
    if not right_text:
        return Paragraph(left_markup, styles["entryTitle"])
    right_width = min(1.85 * inch, usable_width * 0.34)
    left_width = usable_width - right_width
    table = Table(
        [[
            Paragraph(left_markup, styles["entryTitle"]),
            Paragraph(escape(right_text), styles["entryDate"]),
        ]],
        colWidths=[left_width, right_width],
    )
    table.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return table


def _description_flowables(text, styles):
    if not text:
        return []
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) == 1:
        return [Paragraph(escape(lines[0]), styles["body"])]
    return [
        Paragraph(f"&bull;&nbsp;&nbsp;{escape(line.lstrip('-•* '))}", styles["bullet"])
        for line in lines
    ]


def _skills_flowables(skills, usable_width, styles):
    columns = 3
    col_width = usable_width / columns
    rows = []
    for index in range(0, len(skills), columns):
        chunk = skills[index:index + columns]
        row = [
            Paragraph(f"&bull;&nbsp;&nbsp;{escape(skill)}", styles["skillItem"])
            for skill in chunk
        ]
        while len(row) < columns:
            row.append("")
        rows.append(row)

    table = Table(rows, colWidths=[col_width] * columns, splitByRow=1)
    table.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return [table]


def generate_resume_pdf(context):
    """Render an A4 ATS-friendly Resume PDF from a sanitized resume context."""
    margin_x = 0.55 * inch
    usable_width = A4[0] - (2 * margin_x)

    styles = {
        "name": ParagraphStyle(
            "ResumeName",
            fontName=_BOLD_FONT,
            fontSize=20,
            leading=24,
            textColor=_INK_PRIMARY,
            alignment=TA_LEFT,
            spaceAfter=2,
        ),
        "headline": ParagraphStyle(
            "ResumeHeadline",
            fontName=_BOLD_FONT,
            fontSize=10.5,
            leading=14,
            textColor=_ACCENT,
            spaceAfter=4,
        ),
        "contact": ParagraphStyle(
            "ResumeContact",
            fontName=_BASE_FONT,
            fontSize=9,
            leading=13,
            textColor=_INK_SECONDARY,
            spaceAfter=2,
        ),
        "sectionHeading": ParagraphStyle(
            "ResumeSectionHeading",
            fontName=_BOLD_FONT,
            fontSize=10,
            leading=13,
            textColor=_ACCENT,
            spaceBefore=4,
            spaceAfter=2,
            keepWithNext=True,
        ),
        "entryTitle": ParagraphStyle(
            "ResumeEntryTitle",
            fontName=_BOLD_FONT,
            fontSize=10,
            leading=13.5,
            textColor=_INK_PRIMARY,
        ),
        "entrySubtitle": ParagraphStyle(
            "ResumeEntrySubtitle",
            fontName=_ITALIC_FONT,
            fontSize=9.2,
            leading=12.5,
            textColor=_INK_SECONDARY,
            spaceAfter=2,
        ),
        "entryDate": ParagraphStyle(
            "ResumeEntryDate",
            fontName=_BASE_FONT,
            fontSize=8.8,
            leading=12.5,
            textColor=_INK_SECONDARY,
            alignment=TA_RIGHT,
        ),
        "body": ParagraphStyle(
            "ResumeBody",
            fontName=_BASE_FONT,
            fontSize=9.3,
            leading=13.5,
            textColor=_INK_PRIMARY,
            spaceAfter=3,
        ),
        "bullet": ParagraphStyle(
            "ResumeBullet",
            fontName=_BASE_FONT,
            fontSize=9.2,
            leading=13,
            leftIndent=10,
            firstLineIndent=-8,
            textColor=_INK_PRIMARY,
            spaceAfter=2,
        ),
        "meta": ParagraphStyle(
            "ResumeMeta",
            fontName=_BASE_FONT,
            fontSize=8.8,
            leading=12.5,
            textColor=_INK_SECONDARY,
            spaceAfter=2,
        ),
        "skillItem": ParagraphStyle(
            "ResumeSkillItem",
            fontName=_BASE_FONT,
            fontSize=9.2,
            leading=12.5,
            textColor=_INK_PRIMARY,
        ),
    }

    story = [Paragraph(escape(context["fullName"]), styles["name"])]
    if context.get("headline"):
        story.append(Paragraph(escape(context["headline"]), styles["headline"]))

    contact_parts = [part for part in (context.get("email"), context.get("phone"), context.get("location")) if part]
    if contact_parts:
        story.append(Paragraph("  |  ".join(escape(part) for part in contact_parts), styles["contact"]))

    links = context.get("links") or []
    if links:
        link_markup = "  |  ".join(
            f'<link href="{escape(url, {"\"": "&quot;"})}" color="#235347">{escape(label)}: {escape(_display_url(url))}</link>'
            for label, url in links
        )
        story.append(Paragraph(link_markup, styles["contact"]))

    story.append(HRFlowable(
        width="100%",
        thickness=1.25,
        color=_ACCENT,
        spaceBefore=5,
        spaceAfter=6,
    ))

    if context.get("summary"):
        story.extend(_section_header("Professional Summary", styles))
        story.append(Paragraph(escape(context["summary"]), styles["body"]))

    if context.get("skills"):
        story.extend(_section_header("Skills", styles))
        story.extend(_skills_flowables(context["skills"], usable_width, styles))

    if context.get("experience"):
        story.extend(_section_header("Experience", styles))
        for item in context["experience"]:
            header_parts = []
            if item["position"]:
                header_parts.append(f"<b>{escape(item['position'])}</b>")
            if item["organization"]:
                org_label = escape(item["organization"])
                header_parts.append(org_label if not header_parts else f"— {org_label}")
            if item["employmentType"]:
                header_parts.append(f"({escape(item['employmentType'])})")
            entry_blocks = [
                _split_row(" ".join(header_parts), item["dateRange"], usable_width, styles),
                *_description_flowables(item["description"], styles),
                Spacer(1, 5),
            ]
            story.append(KeepTogether(entry_blocks))

    if context.get("projects"):
        story.extend(_section_header("Projects", styles))
        for item in context["projects"]:
            title_markup = f"<b>{escape(item['title'])}</b>"
            if item["role"]:
                title_markup += f" — {escape(item['role'])}"
            entry_blocks = [_split_row(title_markup, item["completionDate"], usable_width, styles)]
            entry_blocks.extend(_description_flowables(item["description"], styles))
            if item["technologies"]:
                entry_blocks.append(
                    Paragraph(f"<b>Technologies:</b> {escape(', '.join(item['technologies']))}", styles["meta"])
                )
            if item["links"]:
                link_markup = "  |  ".join(
                    f'<link href="{escape(url, {"\"": "&quot;"})}" color="#235347">{escape(label)}: {escape(_display_url(url))}</link>'
                    for label, url in item["links"]
                )
                entry_blocks.append(Paragraph(link_markup, styles["meta"]))
            entry_blocks.append(Spacer(1, 5))
            story.append(KeepTogether(entry_blocks))

    if context.get("education"):
        story.extend(_section_header("Education", styles))
        for item in context["education"]:
            degree_label = item["degree"] or item["institution"]
            if item["fieldOfStudy"]:
                degree_label = f"{degree_label} · {item['fieldOfStudy']}" if degree_label else item["fieldOfStudy"]
            entry_blocks = [_split_row(f"<b>{escape(degree_label)}</b>", item["dateRange"], usable_width, styles)]
            if item["institution"] and item["degree"]:
                entry_blocks.append(Paragraph(escape(item["institution"]), styles["entrySubtitle"]))
            if item["details"]:
                entry_blocks.append(Paragraph(escape(item["details"]), styles["meta"]))
            entry_blocks.append(Spacer(1, 5))
            story.append(KeepTogether(entry_blocks))

    if context.get("coursesAndCertifications"):
        story.extend(_section_header("Courses & Certifications", styles))
        for item in context["coursesAndCertifications"]:
            title_markup = f"<b>{escape(item['title'])}</b>"
            if item["subtitle"]:
                title_markup += f" — {escape(item['subtitle'])}"
            entry_blocks = [_split_row(title_markup, item["date"], usable_width, styles)]
            if item["meta"]:
                entry_blocks.append(Paragraph(escape(item["meta"]), styles["meta"]))
            if item["url"]:
                safe_href = escape(item["url"], {"\"": "&quot;"})
                entry_blocks.append(
                    Paragraph(
                        f'<link href="{safe_href}" color="#235347">Credential: {escape(_display_url(item["url"]))}</link>',
                        styles["meta"],
                    )
                )
            entry_blocks.append(Spacer(1, 4))
            story.append(KeepTogether(entry_blocks))

    output = io.BytesIO()
    doc = SimpleDocTemplate(
        output,
        pagesize=A4,
        leftMargin=margin_x,
        rightMargin=margin_x,
        topMargin=0.55 * inch,
        bottomMargin=0.60 * inch,
        title=f"{context['fullName']} - Resume",
        author=context["fullName"],
    )
    doc.build(story, canvasmaker=_ResumeNumberedCanvas)
    return output.getvalue()

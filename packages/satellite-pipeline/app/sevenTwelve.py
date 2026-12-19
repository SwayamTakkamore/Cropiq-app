"""Reads a 7/12 extract and resolves it to a parcel we can monitor.

The farmer uploads the document they already hold. From it we need three
things: which survey number, in which village, and whose name is on it. The
survey number plus village resolves against the imported land record to give
the boundary — which is what the satellite is then read for.

Two deliberate positions:

* **The document is evidence, not authority.** Nothing is trusted because the
  PDF says so. The survey number is looked up in the land record and the
  boundary comes from there; a PDF claiming 400 hectares gets whatever the
  record actually holds.

* **A name mismatch warns, it does not block.** Marathi names romanise many
  ways — गजानन किसनराव पाटील is Gajanan / Gajaanan / Gadjanan Kisanrao Patil
  depending on who typed it — and a text layer can be imperfect. Refusing a
  genuine farmer over a fuzzy string comparison is the worse failure, so the
  score is recorded and surfaced rather than enforced.

Devanagari numerals appear throughout a real extract and are normalised on the
way in; a farmer's copy will say भूमापन क्रमांक १९२, not 192.
"""

import re
import subprocess
import tempfile
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path

DEVANAGARI_DIGITS = {chr(0x0966 + i): str(i) for i in range(10)}

# Label variants seen across districts and formats. A 7/12 is not one fixed
# layout — the same field is printed differently depending on who generated it.
SURVEY_LABELS = ("भूमापन क्रमांक", "गट क्रमांक", "सर्वे नं", "सर्व्हे नं", "स.नं", "गट नं")
VILLAGE_LABELS = ("गाव", "ग्राम")
OWNER_LABELS = ("भोगवटादाराचे नाव", "कब्जेदाराचे नाव", "खातेदाराचे नाव", "मालकाचे नाव")
VILLAGE_CODE_LABEL = "गाव कोड"


@dataclass
class ExtractedRecord:
    """What the document says. None where it could not be read."""

    survey_no: str | None = None
    village_name: str | None = None
    village_code: str | None = None
    owner_name: str | None = None
    raw_text: str = ""
    warnings: list[str] = field(default_factory=list)

    @property
    def usable(self) -> bool:
        """Enough to identify a parcel: a survey number and some village hint."""
        return bool(self.survey_no) and bool(self.village_name or self.village_code)


def normalise_digits(text: str) -> str:
    return text.translate(str.maketrans(DEVANAGARI_DIGITS))


def extract_text(pdf_bytes: bytes) -> str:
    """Text layer first; a scan without one yields nothing and says so.

    OCR is deliberately not attempted here. A wrong survey number read off a
    blurry scan would send the whole claim to the wrong parcel, which is worse
    than asking the farmer to enter it.
    """
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as fh:
        fh.write(pdf_bytes)
        fh.flush()
        try:
            result = subprocess.run(
                ["pdftotext", "-layout", fh.name, "-"],
                capture_output=True, timeout=25, check=False,
            )
            if result.returncode == 0:
                return result.stdout.decode("utf-8", errors="replace")
        except (FileNotFoundError, subprocess.TimeoutExpired):
            pass

        try:
            import pdfplumber

            with pdfplumber.open(fh.name) as pdf:
                return "\n".join((page.extract_text() or "") for page in pdf.pages)
        except Exception:
            return ""


def _value_after(text: str, labels, pattern: str) -> str | None:
    """First value matching `pattern` after any of `labels` on the same line."""
    for line in text.splitlines():
        for label in labels:
            index = line.find(label)
            if index == -1:
                continue
            tail = line[index + len(label):]
            # A tabular layout puts the value in the next column, so a run of
            # whitespace is a separator rather than the end of the field.
            match = re.search(pattern, tail)
            if match:
                return match.group(1).strip()
    return None


def parse_extract(pdf_bytes: bytes) -> ExtractedRecord:
    raw = extract_text(pdf_bytes)
    record = ExtractedRecord(raw_text=raw)

    if not raw.strip():
        record.warnings.append(
            "This file has no readable text — it may be a photo or a scan. "
            "Enter the survey number by hand instead."
        )
        return record

    normalised = normalise_digits(raw)

    # Survey numbers carry subdivisions: 84/1, 84/1-अ.
    survey = _value_after(normalised, SURVEY_LABELS, r"[:\s]*([0-9]+(?:\s*/\s*[0-9अ-ह]+)*)")
    if survey:
        record.survey_no = re.sub(r"\s*/\s*", "/", survey)

    code = _value_after(normalised, (VILLAGE_CODE_LABEL,), r"[:\s]*([0-9]{10,20})")
    if code:
        record.village_code = code

    # Village. The portal writes "गाव :- बेला (२६००००)" with a dash after the
    # colon; other generators write "गाव : बेला". Both have to work, and the
    # heading "गाव नमुना सात" must not match — hence requiring the separator.
    for line in raw.splitlines():
        if "गाव" not in line:
            continue
        match = re.search(r"गाव\s*[:：]-?\s*([^\s|]+(?:\s*\([^)]*\))*)", line)
        if match:
            name = match.group(1).strip()
            # A trailing bracket is the village code — but only when it holds
            # digits. Many Umred villages carry a bracketed qualifier that is
            # part of the name and distinguishes two places sharing one:
            # बोरगाव (लांजी) against बोरगाव (कं.).
            record.village_name = re.sub(r"\s*\(\s*[\d०-९]+\s*\)$", "", name).strip()
            code = re.search(r"\((\d{4,20})\)", normalise_digits(line))
            if code and not record.village_code:
                record.village_code = code.group(1)
            break

    record.owner_name = _extract_owner(raw)

    if not record.survey_no:
        record.warnings.append("Could not find a survey number in this document.")
    if not record.owner_name:
        record.warnings.append("Could not find the holder's name in this document.")
    return record


# Anything after this heading belongs to a different field.
_OWNER_STOP = ("इतर अधिकार", "फेरफार", "फे रफार", "शेरा", "पीक पाहणी", "खाते")

# Field labels from the area block, which sits in the column beside the holder
# name and therefore lands between the heading and the value in a
# layout-preserving extract.
_NOT_A_NAME = (
    "लागवड", "पोटखराब", "क्षेत्र", "आकारणी", "एकक", "जिराइत", "बागाइत",
    "वर्ग", "एकूण", "जुडी", "सामाईक", "हे.आर", "भूधारणा", "तरी", "कुळाचे",
    "प्रलंबित", "शेवटचा", "दिनांक", "सीमा", "नमुना", "महाराष्ट्र", "पृष्ठ",
)


def _is_name(candidate: str) -> bool:
    """Is this line plausibly a person's name?

    A layout-preserving extract of a two-column form interleaves the other
    column's fragments and any watermark, so the line after a heading is often
    a stray syllable or a URL rather than the value.
    """
    if len(candidate) < 5 or len(candidate) > 80:
        return False
    if re.search(r"https?://|www\.|@|\.gov|\.in\b", candidate):
        return False
    # A name has at least two words, and no digits.
    if re.search(r"[0-9०-९]", candidate) or len(candidate.split()) < 2:
        return False
    if any(label in candidate for label in (*OWNER_LABELS, *SURVEY_LABELS, *_OWNER_STOP)):
        return False
    # A section heading or a field label, not a person.
    if any(label in candidate for label in _NOT_A_NAME):
        return False
    # Marathi names are three words often enough that a bare two-word line
    # from another column is more likely a label pair than a name; requiring
    # every word to be Devanagari filters those out.
    words = candidate.split()
    return all(re.search(r"[ऀ-ॿ]", w) for w in words)


def _name_runs(line: str) -> list[str]:
    """Devanagari word-runs in a line, split on wide gaps.

    `pdftotext -layout` puts every column of a row on one line separated by
    runs of spaces, so a holder name arrives beside the area block:

        शेताचे एकक        हे.आर.चौ.मी.      ६६४      अशोक नागोराव तायडे

    Splitting on two-or-more spaces recovers the individual cells, and the
    name is whichever cell reads like one.
    """
    return [cell.strip(" :।|·") for cell in re.split(r"\s{2,}", line) if cell.strip()]


def _extract_owner(text: str) -> str | None:
    """The holder's name, found by column rather than by position.

    The name sits under its heading but not necessarily on the following line
    — in the portal layout it shares a line with the area block beside it. So
    each line below the heading is split into cells and the first cell that
    reads like a person's name wins.
    """
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if not any(label in line for label in OWNER_LABELS):
            continue
        for offset, candidate_line in enumerate(lines[i: i + 14]):
            # The heading row carries every column title, "इतर अधिकार" among
            # them, so the stop check cannot apply to it — otherwise the scan
            # ends on the line it starts from.
            if offset > 0 and any(
                stop in candidate_line for stop in ("इतर अधिकार", "पीक पाहणी")
            ):
                break
            for cell in _name_runs(candidate_line):
                if any(label in cell for label in OWNER_LABELS):
                    continue
                if _is_name(cell):
                    return cell
    return None


def name_similarity(document_name: str, account_name: str) -> float:
    """How closely two names agree, allowing for script and spelling drift.

    Both are reduced to a comparable Latin form first — a farmer's account may
    be in English while the extract is in Devanagari — and compared on sorted
    name parts, because ordering and middle names vary.
    """
    if not document_name or not account_name:
        return 0.0

    # The transliterator lives in the repo's shared scripts/ directory, which
    # sits at a different depth in the container (/app/scripts) than in the
    # checkout. Walking up until it is found works in both, and indexing a
    # fixed number of parents does not — it raised IndexError in the image and
    # took every upload down with a 500.
    import sys
    from pathlib import Path as _Path

    here = _Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "scripts"
        if (candidate / "devanagari.py").is_file():
            if str(candidate) not in sys.path:
                sys.path.insert(0, str(candidate))
            break

    try:
        from devanagari import normalise_query, transliterate
    except ImportError:
        # Comparing the raw scripts still separates two different people; it
        # only costs the English-vs-Devanagari match.
        transliterate = lambda s, **_: s  # noqa: E731
        normalise_query = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())  # noqa: E731

    def parts(name: str) -> list[str]:
        latin = transliterate(name) if re.search(r"[ऀ-ॿ]", name) else name
        return sorted(p for p in (normalise_query(w) for w in latin.split()) if len(p) > 1)

    a, b = parts(document_name), parts(account_name)
    if not a or not b:
        return 0.0

    # Best pairing per word rather than a whole-string ratio: a missing middle
    # name should cost something, not everything.
    matched = 0.0
    for word in b:
        best = max((SequenceMatcher(None, word, other).ratio() for other in a), default=0.0)
        matched += best
    per_word = matched / len(b)

    # Word boundaries do not survive PDF extraction intact. Devanagari
    # conjuncts are shaped as separate glyph runs, so "बाळकृष्ण" comes back out
    # of pdftotext as "बाळकृ ष्ण" — one name that now looks like two. Comparing
    # the despaced forms as well recovers that case, and cannot rescue two
    # genuinely different names, which stay different once despaced.
    joined = SequenceMatcher(None, "".join(a), "".join(b)).ratio()
    return round(max(per_word, joined), 3)

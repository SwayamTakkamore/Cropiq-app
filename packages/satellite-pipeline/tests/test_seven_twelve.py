"""Reading a 7/12 extract.

Runs against the generated specimens, which carry real survey numbers and
villages from the land record — so a parser that works here works on the
identifiers the app actually resolves against.
"""

import glob
import os
import re

import pytest

from app.sevenTwelve import name_similarity, parse_extract

SAMPLES = sorted(glob.glob(os.path.join(
    os.path.dirname(__file__), "..", "..", "..", "samples", "712", "*.pdf")))

pytestmark = pytest.mark.skipif(not SAMPLES, reason="no 7/12 specimens present")


@pytest.mark.parametrize("path", SAMPLES[:8])
def test_every_specimen_yields_a_usable_record(path):
    record = parse_extract(open(path, "rb").read())
    assert record.usable, f"{os.path.basename(path)}: {record.warnings}"
    assert record.survey_no
    assert record.village_name


@pytest.mark.parametrize("path", SAMPLES[:8])
def test_the_holder_name_is_found_not_a_footer_url(path):
    """The two-column layout interleaves the other column and the footer, so
    the line after the heading is often not the value."""
    record = parse_extract(open(path, "rb").read())
    assert record.owner_name, record.warnings
    assert "http" not in record.owner_name
    assert "gov.in" not in record.owner_name
    assert len(record.owner_name.split()) >= 2


def test_the_survey_number_matches_the_filename():
    """The specimens are named after the gat number they carry."""
    for path in SAMPLES[:8]:
        expected = os.path.basename(path).split("-gat-")[1].rsplit(".", 1)[0].replace("-", "/")
        record = parse_extract(open(path, "rb").read())
        assert record.survey_no == expected, f"{path}: {record.survey_no} != {expected}"


@pytest.mark.parametrize("path", SAMPLES[:8])
def test_the_village_name_is_read_from_the_portal_layout(path):
    """The portal writes "गाव :- बेला (२६००००)" — a dash after the colon and
    the village code in brackets. A qualifier in brackets is part of the name
    though: बोरगाव (लांजी) is a different village from बोरगाव (कं.), so only a
    numeric bracket is stripped."""
    record = parse_extract(open(path, "rb").read())
    assert record.village_name
    assert not record.village_name.startswith("नमुना")   # not the heading
    assert not re.search(r"\(\s*[\d०-९]+\s*\)", record.village_name)  # code removed


def test_the_holder_name_is_found_beside_the_area_block():
    """In the portal layout the name shares a line with the area column, so a
    whole-line match finds a field label instead. Every specimen must yield a
    name that is not one."""
    labels = ("क्षेत्र", "लागवड", "एकक", "आकारणी", "पोटखराब")
    for path in SAMPLES:
        record = parse_extract(open(path, "rb").read())
        assert record.owner_name, os.path.basename(path)
        assert not any(label in record.owner_name for label in labels), record.owner_name


def test_a_file_with_no_text_layer_says_so():
    record = parse_extract(b"%PDF-1.4\nnot really a pdf\n")
    assert not record.usable
    assert any("readable text" in w or "survey number" in w for w in record.warnings)


# ── name matching ──────────────────────────────────────────────────────────


def test_the_same_person_across_scripts_scores_high():
    assert name_similarity("गजानन किसनराव पाटील", "Gajanan Patil") > 0.8
    assert name_similarity("गजानन किसनराव पाटील", "Gajanan Kisanrao Patil") > 0.8


def test_a_different_person_scores_low():
    """The property that makes the score worth recording at all."""
    assert name_similarity("गजानन किसनराव पाटील", "Ramesh Deshmukh") < 0.5


def test_a_missing_name_scores_zero():
    assert name_similarity("", "Gajanan Patil") == 0.0
    assert name_similarity("गजानन पाटील", "") == 0.0

"""Calamity verification: does the record support what the farmer says?

The cases that matter are the near-misses. A field that is merely ripening
drops a lot of NDVI and must not be paid out; a field damaged by hail loses
canopy with no moisture signal and must be.
"""

from datetime import datetime, timedelta

import pytest

from app.calamity import verify_calamity

EVENT = datetime(2026, 8, 12)


def series(points):
    """(days_before_event, ndvi, ndmi) -> observation dicts."""
    return [
        {
            "date": (EVENT - timedelta(days=d)).strftime("%Y-%m-%d"),
            "ndvi": ndvi,
            "ndmi": ndmi,
        }
        for d, ndvi, ndmi in points
    ]


COLLAPSE = [(14, 0.61, 0.18), (9, 0.44, 0.06), (4, 0.19, -0.05), (1, 0.14, -0.09)]


def test_a_real_collapse_is_confirmed():
    v = verify_calamity(series(COLLAPSE), "2026-08-12")
    assert v.confirmed
    assert v.ndvi_drop is not None and v.ndvi_drop > 0.4
    assert v.moisture_corroborates


def test_a_healthy_field_is_refused():
    v = verify_calamity(
        series([(14, 0.68, 0.21), (9, 0.70, 0.22), (4, 0.71, 0.20), (1, 0.69, 0.21)]),
        "2026-08-12",
    )
    assert not v.confirmed and not v.indeterminate
    assert "still growing" in v.reason


def test_a_ripening_crop_is_not_a_calamity():
    """The false positive worth guarding: NDVI falls a long way as a crop
    matures, but the canopy is still there."""
    v = verify_calamity(
        series([(14, 0.88, 0.30), (9, 0.80, 0.26), (4, 0.72, 0.24), (1, 0.66, 0.22)]),
        "2026-08-12",
    )
    assert not v.confirmed
    assert v.ndvi_drop is not None and v.ndvi_drop > 0.12  # it did drop
    assert v.ndvi_after is not None and v.ndvi_after > 0.45  # but is still green


def test_an_already_bare_field_is_refused():
    v = verify_calamity(
        series([(14, 0.16, -0.10), (9, 0.15, -0.11), (4, 0.14, -0.09), (1, 0.13, -0.12)]),
        "2026-08-12",
    )
    assert not v.confirmed
    assert "already low" in v.reason


def test_hail_is_confirmed_without_a_moisture_signal():
    """Canopy stripped, leaf water intact. Requiring NDMI would reject this."""
    v = verify_calamity(
        series([(14, 0.66, 0.20), (9, 0.60, 0.19), (4, 0.22, 0.18), (1, 0.18, 0.19)]),
        "2026-08-12",
    )
    assert v.confirmed
    assert not v.moisture_corroborates


def test_the_wrong_date_does_not_borrow_another_period():
    """A real collapse in August must not support a claim about June."""
    v = verify_calamity(series(COLLAPSE), "2026-06-01")
    assert not v.confirmed


def test_too_little_data_is_not_a_refusal():
    """Cloud is worst during monsoon, which is when kharif crops fail. Saying
    'we cannot tell' is honest; 'refused' is not."""
    v = verify_calamity(series([(6, 0.30, 0.02)]), "2026-08-12")
    assert not v.confirmed
    assert v.indeterminate
    assert "not been refused" in v.reason


@pytest.mark.parametrize("bad", ["", "not-a-date", "2026-13-45"])
def test_an_unreadable_date_is_indeterminate(bad):
    v = verify_calamity(series(COLLAPSE), bad)
    assert v.indeterminate and not v.confirmed


def test_a_future_date_is_rejected_kindly():
    future = (datetime.now() + timedelta(days=30)).strftime("%Y-%m-%d")
    v = verify_calamity(series(COLLAPSE), future)
    assert v.indeterminate
    assert "future" in v.reason

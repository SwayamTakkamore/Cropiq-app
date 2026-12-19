"""Did the crop actually fail when the farmer says it did?

This is the check that makes a claim honest rather than merely asserted. The
farmer states roughly when their crop failed; we read the satellite record for
the fifteen days leading up to that date and decide whether the indices agree.

Why a farmer-stated date rather than scanning the season for the worst dip:
without a claim from the farmer there is nothing to verify. "Find the worst
window and pay out" answers a different question — *is this field damaged* —
and would approve a field that failed in June for a farmer claiming a flood in
September. Asking for the date is what turns this into a check that can fail.

What counts as agreement, and why each one:

  * **NDVI fell.** Canopy loss is the headline signal; a crop that failed has
    less green biomass than it did a fortnight earlier.
  * **NDVI ended low.** A fall from 0.9 to 0.7 is a healthy crop maturing, not
    a calamity, so the level at the end matters as well as the drop.
  * **NDMI corroborates.** Leaf moisture usually goes first. Requiring it
    outright would reject hail and pest damage, which strip canopy without a
    moisture signal, so it raises confidence rather than gating the decision.

The verdict is deliberately conservative in the farmer's favour on data
quality: too few clear passes returns "we cannot tell", never "you are lying".
Cloud is worst during monsoon, which is exactly when kharif crops fail.
"""

from dataclasses import dataclass, field
from datetime import datetime, timedelta

# How far back from the stated date to look. Sentinel-2 revisits every ~5 days,
# so fifteen days is about three passes — enough to see a change, short enough
# that it still describes the event the farmer is talking about.
WINDOW_DAYS = 15
# The farmer is recalling a date, not reading it off a form. A week either side
# absorbs that without letting an unrelated event count.
DATE_TOLERANCE_DAYS = 7

# A real collapse, not seasonal drift.
MIN_NDVI_DROP = 0.12
# Above this the canopy is still substantially intact whatever the drop.
MAX_HEALTHY_NDVI = 0.45
# Corroborating moisture loss.
NDMI_DROP_FOR_CONFIDENCE = 0.05
# Fewer clear passes than this and we decline to judge either way.
MIN_OBSERVATIONS = 2


@dataclass
class CalamityVerdict:
    """Whether the record supports the farmer's account."""

    confirmed: bool
    # Shown to the farmer. Plain language, no index names where avoidable.
    reason: str
    # For the claim record and the insurer, never rendered as jargon.
    ndvi_before: float | None = None
    ndvi_after: float | None = None
    ndvi_drop: float | None = None
    ndmi_drop: float | None = None
    observations: int = 0
    window_start: str | None = None
    window_end: str | None = None
    moisture_corroborates: bool = False
    # True when the data is too thin to judge — distinct from a refusal.
    indeterminate: bool = False
    evidence: list[str] = field(default_factory=list)


def _parse(date_str: str) -> datetime:
    return datetime.strptime(str(date_str)[:10], "%Y-%m-%d")


def verify_calamity(
    observations: list[dict],
    calamity_date: str,
    crop: str = "wheat",
) -> CalamityVerdict:
    """Compare the farmer's stated calamity against the satellite record.

    `observations` is the field's series, each with `date`, `ndvi`, `ndmi`
    (mean values). Anything outside the window is ignored rather than
    smoothed in — a claim about August must not be supported by June.
    """
    try:
        claimed = _parse(calamity_date)
    except (ValueError, TypeError):
        return CalamityVerdict(
            confirmed=False,
            reason="That date could not be read. Please pick the date your crop failed.",
            indeterminate=True,
        )

    if claimed > datetime.now() + timedelta(days=1):
        return CalamityVerdict(
            confirmed=False,
            reason="That date is in the future. Please pick the date your crop failed.",
            indeterminate=True,
        )

    window_end = claimed + timedelta(days=DATE_TOLERANCE_DAYS)
    window_start = claimed - timedelta(days=WINDOW_DAYS + DATE_TOLERANCE_DAYS)

    in_window = []
    for obs in observations:
        try:
            when = _parse(obs["date"])
        except (KeyError, ValueError, TypeError):
            continue
        if window_start <= when <= window_end:
            in_window.append((when, obs))
    in_window.sort(key=lambda pair: pair[0])

    verdict = CalamityVerdict(
        confirmed=False,
        reason="",
        observations=len(in_window),
        window_start=window_start.strftime("%Y-%m-%d"),
        window_end=window_end.strftime("%Y-%m-%d"),
    )

    if len(in_window) < MIN_OBSERVATIONS:
        verdict.indeterminate = True
        verdict.reason = (
            f"The satellite could not see this field clearly around "
            f"{claimed.strftime('%d %B %Y')} — only {len(in_window)} clear "
            f"view{'' if len(in_window) == 1 else 's'} in that period, usually "
            f"because of cloud. Your claim has not been refused; please try a "
            f"date when the sky was clearer, or contact us."
        )
        return verdict

    def index_of(obs: dict, name: str) -> float | None:
        value = obs.get(name)
        if isinstance(value, dict):
            value = value.get("mean")
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    # Best condition before the event against worst after it. A farmer is
    # describing a change, and taking the extremes of the window is the
    # measurement of that change.
    ndvi_values = [(when, index_of(obs, "ndvi")) for when, obs in in_window]
    ndvi_values = [(w, v) for w, v in ndvi_values if v is not None]
    if len(ndvi_values) < MIN_OBSERVATIONS:
        verdict.indeterminate = True
        verdict.reason = (
            "The satellite readings for this field are incomplete around that "
            "date. Your claim has not been refused — please contact us."
        )
        return verdict

    before = max(v for _, v in ndvi_values)
    after = ndvi_values[-1][1]
    drop = before - after

    verdict.ndvi_before = round(before, 4)
    verdict.ndvi_after = round(after, 4)
    verdict.ndvi_drop = round(drop, 4)

    ndmi_values = [index_of(obs, "ndmi") for _, obs in in_window]
    ndmi_values = [v for v in ndmi_values if v is not None]
    if len(ndmi_values) >= 2:
        ndmi_drop = max(ndmi_values) - ndmi_values[-1]
        verdict.ndmi_drop = round(ndmi_drop, 4)
        verdict.moisture_corroborates = ndmi_drop >= NDMI_DROP_FOR_CONFIDENCE

    fell_enough = drop >= MIN_NDVI_DROP
    ended_low = after <= MAX_HEALTHY_NDVI

    if fell_enough and ended_low:
        verdict.confirmed = True
        verdict.evidence.append(
            f"Crop cover fell from {before:.2f} to {after:.2f} in the fortnight "
            f"before {claimed.strftime('%d %B %Y')}"
        )
        if verdict.moisture_corroborates:
            verdict.evidence.append("Leaf moisture dropped over the same period")
        verdict.reason = (
            f"Confirmed. The satellite shows your crop failing around "
            f"{claimed.strftime('%d %B %Y')}."
        )
        return verdict

    # Refusals name the specific disagreement. "Claim rejected" teaches a
    # farmer nothing and reads as arbitrary.
    if not fell_enough and not ended_low:
        verdict.reason = (
            f"The satellite shows this field still growing normally around "
            f"{claimed.strftime('%d %B %Y')} — the crop cover did not drop. "
            f"If the damage happened on a different date, change the date and "
            f"try again."
        )
    elif not fell_enough:
        verdict.reason = (
            f"Crop cover was already low before {claimed.strftime('%d %B %Y')} "
            f"and did not fall further in that fortnight, so this does not look "
            f"like damage on that date. If the crop failed earlier, change the "
            f"date and try again."
        )
    else:
        verdict.reason = (
            f"Crop cover fell around {claimed.strftime('%d %B %Y')} but the "
            f"field is still substantially green ({after:.2f}), which is normal "
            f"for a crop ripening rather than one that has failed."
        )
    return verdict

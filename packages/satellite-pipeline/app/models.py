from pydantic import BaseModel, Field


class IndexStats(BaseModel):
    mean: float
    std: float
    min: float
    max: float
    median: float


class BandMeans(BaseModel):
    """Mean surface reflectance per Sentinel-2 band, over unmasked pixels."""

    red: float
    green: float
    blue: float
    nir: float
    swir: float


class Observation(BaseModel):
    field_id: str
    date: str
    ndvi: IndexStats
    evi: IndexStats
    ndmi: IndexStats
    bands: BandMeans | None = None
    cloud_cover_pct: float
    pixel_count: int
    scene_id: str
    source: str
    anomaly_z: float
    stale: bool = False
    low_confidence: bool = False


class CadastralRef(BaseModel):
    """Where a field sits in the land-records system.

    Present when the farmer selected their parcel by survey number rather than
    by typing a coordinate. `plot_id` is the join key back to the cadastral
    layer and is unique across the taluka, which is what lets the registry
    refuse a second field on the same parcel.
    """

    plot_id: str
    survey_no: str | None = None
    plot_uid: str | None = None
    village_code: str
    village_name: str | None = None
    village_name_en: str | None = None
    taluka_name: str | None = None
    taluka_name_en: str | None = None
    district_name: str | None = None
    # The area the land record states. Kept beside the area computed from the
    # geometry so a mismatch is visible rather than averaged away.
    area_ha: float | None = None
    # The record's *cultivable* area, in hectares. Zero where a plot is booked
    # entirely as kharaba, so it is not a plot size.
    area_reported_ha: float | None = None
    # Uncultivable area, hectares. Reported per khata rather than per plot, so
    # it can exceed the plot's own area and is never subtracted from one.
    pot_kharaba_ha: float | None = None
    owner_names: list[str] = []
    n_owners: int = 0
    khata_no: list[str] = []
    n_holders: int = 0


class FieldOut(BaseModel):
    field_id: str
    name: str
    crop: str
    geometry: dict
    bbox: list[float]
    area_ha: float
    planting_date: str | None = None
    owner_pk: str | None = None
    last_updated: str | None = None
    latest_ndvi: float | None = None
    latest_bands: BandMeans | None = None
    cadastral: CadastralRef | None = None


class RegisterFieldRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    crop: str = "wheat"
    geometry: dict | None = None
    planting_date: str | None = None
    # Register by land record instead of by geometry. When set, the boundary
    # is read from the cadastral layer rather than taken from the request, so
    # a client cannot claim one parcel and send the shape of another.
    plot_id: str | None = None


class IngestRequest(BaseModel):
    field_id: str
    date_to: str | None = None


class TimeSeriesPoint(BaseModel):
    date: str
    ndvi_mean: float
    ndvi_median: float
    evi_mean: float
    ndmi_mean: float
    stale: bool = False
    low_confidence: bool = False

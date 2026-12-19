from pydantic import BaseModel, Field


class Hazard(BaseModel):
    type: str
    severity: str
    probability: float
    expected_window: str


class PredictionResult(BaseModel):
    field_id: str
    yield_impact_pct: float
    confidence_interval: list[float]
    contributing_factors: list[str]
    hazards: list[Hazard]
    model_version: str
    training_data_source: str
    low_confidence: bool
    warnings: list[str] = []
    timestamp: str


class PredictRequest(BaseModel):
    field_id: str
    indices: dict
    weather: dict | None = None
    crop: str = "wheat"
    low_confidence: bool = False  # propagated from satellite (pixel_count < 100)


class ModelInfo(BaseModel):
    model_version: str
    features: list[str]
    r2_score: float
    rmse: float
    last_trained: str
    samples_trained: int
    training_data_source: str
    feature_importance: dict[str, float]


class TrainSample(BaseModel):
    features: dict
    label: float = Field(ge=0, le=100)


class TrainRequest(BaseModel):
    samples: list[TrainSample]


class ForecastRequest(BaseModel):
    field_id: str
    crop: str = "wheat"
    # Lead times in days. Defaults straddle a Sentinel-2 revisit either side of
    # a fortnight, which is roughly the window a farmer can still act within.
    horizons: list[int] = [10, 20, 30]
    # Supplied directly by tests and by callers that already hold the history;
    # otherwise fetched from the satellite pipeline.
    observations: list[dict] = []

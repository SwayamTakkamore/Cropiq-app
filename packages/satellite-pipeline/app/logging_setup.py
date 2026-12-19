import json
import logging
import time

# RESTRICTED-class data must never appear in a log line at any level.
# Enforced with a filter, not discipline (doc 06 §1).
REDACT_KEYS = ("deed", "seed", "secret", "private_key", "ndvi_values", "aadhaar", "identity")


class RedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = str(record.getMessage()).lower()
        for key in REDACT_KEYS:
            if key in message:
                record.msg = f"[REDACTED — log line matched restricted key '{key}']"
                record.args = ()
                break
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": round(time.time(), 3),
            "level": record.levelname,
            "service": "satellite-pipeline",
            "event": record.getMessage(),
        }
        for attr in ("field_id", "duration_ms", "request_id"):
            if hasattr(record, attr):
                payload[attr] = getattr(record, attr)
        return json.dumps(payload)


def setup_logging() -> logging.Logger:
    logger = logging.getLogger("satellite")
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(JsonFormatter())
        handler.addFilter(RedactionFilter())
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    return logger


log = setup_logging()

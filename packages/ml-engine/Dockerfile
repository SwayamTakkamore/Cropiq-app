FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ app/
COPY training/ training/
# The forecaster is mounted at runtime, not baked in: it is retrained from
# real imagery far more often than this image changes.
ENV FORECAST_MODEL_PATH=/app/models/forecaster.pt
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

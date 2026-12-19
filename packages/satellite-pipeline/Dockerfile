FROM python:3.12-slim
WORKDIR /app

# poppler-utils provides pdftotext, which reads the uploaded 7/12 extract.
# Without it every upload fails as "no text in that file", which looks like a
# bad document rather than a missing dependency.
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ app/
COPY scripts/ scripts/
COPY entrypoint.sh ./
RUN chmod +x entrypoint.sh
EXPOSE 8000
CMD ["./entrypoint.sh"]

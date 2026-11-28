# syntax=docker/dockerfile:1

FROM python:3.13-slim AS builder
WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

FROM python:3.13-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH"

RUN useradd --create-home --uid 10001 --shell /sbin/nologin botuser

WORKDIR /app
COPY --from=builder /opt/venv /opt/venv
COPY bot.py cli.py health.py http_utils.py media.py models.py pyproject.toml ./
COPY providers/ ./providers/

RUN chown -R botuser:botuser /app

USER botuser
EXPOSE 8080

CMD ["python", "bot.py"]

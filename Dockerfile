FROM gcr.io/distroless/python3-debian13:nonroot@sha256:72de1dda9d4c52c370e2ef2d93c28e3e1a8193c92058b7dfa42bace38a83d114

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY app.py game.js index.html styles.css /app/
WORKDIR /app
USER 65532:65532
EXPOSE 8000
ENTRYPOINT ["/usr/bin/python3", "/app/app.py"]

# Tetris Arena

Play Tetris in your browser, challenge an AI pilot, or watch two models face off. Solo play needs no model or API key.

## Run with Docker Compose

```sh
docker compose up -d --build
```

Open <http://127.0.0.1:8000>. If port 8000 is busy, run `TETRIS_PORT=8001 docker compose up -d --build` and open <http://127.0.0.1:8001>. Stop the game with `docker compose down`.

Compose binds the game to loopback and uses host networking to reach Ollama on the same machine. On Docker Desktop 4.34 or newer, enable **Settings → Resources → Network → Enable host networking** first. The game runs as a non-root user in a shell-free, read-only container.

## Optional AI pilots

- **Ollama:** With Ollama running at `http://127.0.0.1:11434`, pull a model (for example, `ollama pull qwen2.5:0.5b`). In the game, open **Connections → Refresh models**, then select the model as a pilot. See [models.md](models.md) for more choices.
- **OpenRouter:** Add your API key in **Connections** to use the Jev pilot, or export `OPENROUTER_API_KEY` before starting Compose.

To run without Docker, use `python3 app.py` and open <http://127.0.0.1:8000>. No Python packages need to be installed.

# Models for Tetris Arena

The game reads installed models from the Ollama server at `http://127.0.0.1:11434`. Use Ollama 0.40.4 or newer for the decision models below.

## Install Ollama

**Linux**

```sh
curl -fsSL https://ollama.com/install.sh | sh
```

**macOS**

Download the app from https://ollama.com/download, or install with Homebrew:

```sh
brew install --cask ollama
```

**Windows**

Download the installer from https://ollama.com/download and run it.

Then start Ollama (it runs at `http://127.0.0.1:11434`):

```sh
ollama serve
```

Verify the server responds:

```sh
curl -fsS http://127.0.0.1:11434/api/tags
```

## Install Docker

**Linux** — use your distribution's package manager, then enable the service:

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker $USER
```

Log out and back in (or run `newgrp docker`) for group membership to take effect.

**macOS** — download Docker Desktop from https://www.docker.com/products/docker-desktop/ or install with Homebrew:

```sh
brew install --cask docker
```

**Windows** — download Docker Desktop from https://www.docker.com/products/docker-desktop/ and run the installer.

Verify Docker works:

```sh
docker run --rm hello-world
```

## Install in Ollama

Run these commands with Ollama running:

```sh
ollama pull laya:latest       # System One, 844 MB
ollama pull kev:0.8b-q8_0     # System One, 812 MB
ollama pull tev1:0.8b-q8_0    # System One, 834 MB
ollama pull d1-omni:600m      # System One, 850 MB
ollama pull qwen2.5:0.5b      # Chat with structured JSON, 398 MB
ollama list
```

If the server is running but the `ollama` CLI isn't available in your shell, use its HTTP API:

```sh
for model in laya:latest kev:0.8b-q8_0 tev1:0.8b-q8_0 d1-omni:600m qwen2.5:0.5b; do
  curl --fail-with-body --silent --show-error http://127.0.0.1:11434/api/pull \
    -H 'Content-Type: application/json' \
    -d "{\"model\":\"$model\",\"stream\":false}" || break
  printf '\n'
done
curl --fail-with-body --silent --show-error http://127.0.0.1:11434/api/tags
```

In the game, open **Connections → Refresh models**, then select a model as a pilot. Try **Laya vs. Kev** for a decision-model comparison or **Laya vs. Qwen** to compare decision and chat models. The sizes above are downloads; runtime memory usage varies.

## OpenDecider-nano (standalone)

OpenDecider-nano uses its own Python server. It doesn't appear in the game's Ollama model picker. To test it separately on CPU with Python 3.10 or newer, use port `8001` so it can run alongside Tetris on `8000`:

```sh
python3 -m venv "$HOME/.venvs/opendecider"
"$HOME/.venvs/opendecider/bin/python" -m pip install 'opendecider[serve]'
"$HOME/.venvs/opendecider/bin/opendecider" serve \
  --model manjunathshiva/opendecider-nano --device cpu --host 127.0.0.1 --port 8001
```

The first start downloads the weights. The decision endpoint is `http://127.0.0.1:8001/v1/systemone`.

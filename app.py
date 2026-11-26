import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import ascii_uppercase
from urllib.error import HTTPError
from urllib.request import Request, urlopen


OLLAMA = "http://127.0.0.1:11434"
OPENROUTER = "https://openrouter.ai/api/alpha/decisions"
JEV_MODEL = "typesafe/jev-1.14"
JEV_CANONICAL_MODEL = "typesafe/jev-1.14-20261014"
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "").strip()
OPENROUTER_ERRORS = {
    401: "API key rejected.",
    402: "Insufficient credits.",
    403: "The key cannot access Jev. Check its permissions or spending limit.",
    404: "TypeSafe Jev is unavailable.",
    429: "Rate limit reached.",
}
LANDING_FIELDS = ("column", "row", "turns", "cleared", "holes", "maxHeight", "roughness")
ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/styles.css": ("styles.css", "text/css"),
    "/game.js": ("game.js", "text/javascript"),
}


def ollama(path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = Request(OLLAMA + path, data=data, headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=120 if data else 5) as res:
        return json.load(res)


def openrouter(payload, api_key):
    payload = {**payload, "model": JEV_MODEL,
               "provider": {"only": ["typesafe"], "allow_fallbacks": False}}
    req = Request(OPENROUTER, data=json.dumps(payload).encode(),
                  headers={"Content-Type": "application/json"})
    req.add_unredirected_header("Authorization", f"Bearer {api_key}")
    with urlopen(req, timeout=8) as res:
        result = json.load(res)
    if result["model"] not in (JEV_MODEL, JEV_CANONICAL_MODEL) or result["provider"] != "TypeSafe":
        raise ValueError("OpenRouter did not return the pinned TypeSafe Jev model.")
    return result


def decision_choice(model, options, ids, openrouter_key=""):
    # Use short, local labels in the choice question; keep the board data in the state.
    labels = dict(zip(ascii_uppercase, ids))
    fields = LANDING_FIELDS
    ranked = all("nextCleared" in options[index] for index in ids)
    if ranked:
        fields += ("nextCleared",)
    rows = ["Legal Tetris landings and the resulting board:",
            "Move Column Row QuarterTurns LinesCleared CoveredHoles MaxHeight Roughness"
            + (" LinesClearedByNextPiece" if ranked else "")]
    for label, index in labels.items():
        values = (str(options[index].get(field, "-")) for field in fields)
        rows.append(" ".join([label, *values]))

    criteria = dict.fromkeys(labels)
    if ranked:
        for label, index in labels.items():
            option = options[index]
            recommended = "Engine's top recommendation. " if index == 0 else ""
            criteria[label] = (f"{recommended}Clears {option['cleared']} lines now, "
                               f"leaves {option['holes']} holes, can clear {option['nextCleared']} next.")
    payload = {
        "model": model,
        "state": "\n".join(rows),
        "questions": {"move": {
            "type": "choice",
            "instructions": "Pick the best Tetris landing. Avoid covered holes and high stacks. "
                            "Prefer clearing lines now or with the next piece. If unsure, use the recommendation.",
            "criteria": criteria,
        }},
    }
    result = openrouter(payload, openrouter_key) if openrouter_key else ollama("/v1/systemone", payload)
    return labels[result["answers"]["move"]["choice"]]


def choose_move(model, options, openrouter_key=""):
    ids = list(range(len(options)))
    if len(ids) == 1:
        return ids[0]

    if openrouter_key:
        return decision_choice(JEV_MODEL, options, ids, openrouter_key)

    capabilities = ollama("/api/show", {"model": model}).get("capabilities", [])
    if "decision" in capabilities:
        if len(ids) > len(ascii_uppercase):
            # A piece has at most 40 candidates; two balanced groups both fit in 26 labels.
            middle = len(ids) // 2
            ids = [decision_choice(model, options, ids[:middle]),
                   decision_choice(model, options, ids[middle:])]
        return decision_choice(model, options, ids)

    schema = {
        "type": "object",
        "properties": {"id": {"type": "integer", "enum": ids}},
        "required": ["id"],
    }
    result = ollama("/api/chat", {
        "model": model,
        "stream": False,
        "format": schema,
        "options": {"temperature": 0},
        "messages": [
            {"role": "system", "content": "You play Tetris. Pick one landing from the list. "
             "Prefer clearing lines and avoiding covered holes, high stacks and rough surfaces. "
             "The metrics describe the board after that landing. Return its id as JSON."},
            {"role": "user", "content": json.dumps(options)},
        ],
    })
    move = json.loads(result["message"]["content"])["id"]
    if type(move) is not int or move not in ids:
        raise ValueError("Invalid move")
    return move


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, mime="application/json"):
        if mime == "application/json":
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def is_loopback_request(self):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        origin = self.headers.get("Origin", f"http://{host}" if self.command == "GET" else "")
        return (self.client_address[0] == "127.0.0.1"
                and host in {f"127.0.0.1:{port}", f"localhost:{port}"}
                and origin == f"http://{host}"
                and not any(header in self.headers for header in ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host")))

    def do_GET(self):
        if self.path in ASSETS:
            name, mime = ASSETS[self.path]
            self.reply(200, (ROOT / name).read_bytes(), mime)
        elif self.path == "/api/models":
            local = self.is_loopback_request()
            catalog = {"models": [], "jev": bool(OPENROUTER_API_KEY) and local, "openrouterAllowed": local}
            try:
                models = ollama("/api/tags")["models"]
                catalog["models"] = [m["name"] for m in models]
            except (OSError, ValueError, KeyError, TypeError):
                catalog["ollamaError"] = "Ollama is unavailable on port 11434."
            self.reply(200, catalog)
        else:
            self.reply(404, {"error": "Route not found."})

    def do_POST(self):
        if self.path == "/api/openrouter/validate":
            return self.validate_openrouter_key()
        if self.path != "/api/move":
            return self.reply(404, {"error": "Route not found."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 32768:
                raise ValueError()
            data = json.loads(self.rfile.read(size))
            model, options = data["model"], data["options"]
            provider = data.get("provider", "ollama")
            if provider not in ("ollama", "openrouter") or not isinstance(model, str) or not model:
                raise ValueError()
            if not isinstance(options, list) or not 1 <= len(options) <= 40:
                raise ValueError()
            if not all(isinstance(option, dict) for option in options):
                raise ValueError()
            if provider == "openrouter":
                if model != JEV_MODEL:
                    return self.reply(400, {"error": f"OpenRouter only supports {JEV_MODEL} in this game."})
                fields = LANDING_FIELDS + ("nextCleared",)
                if len(options) > 3 or any(type(option.get(field)) is not int or not 0 <= option[field] <= 200
                                           for option in options for field in fields):
                    raise ValueError()
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.reply(400, {"error": "Invalid request."})
        jev = provider == "openrouter"
        key = ""
        if jev:
            key = self.get_openrouter_key(allow_server_key=True)
            if not key:
                return
        name = "OpenRouter" if jev else "Ollama"
        try:
            move = choose_move(model, options, openrouter_key=key)
        except HTTPError as e:
            detail = OPENROUTER_ERRORS.get(e.code, "") if jev else "Check the selected model and your Ollama version."
            return self.reply(502, {"error": f"{name} returned HTTP {e.code}. {detail}".strip()})
        except OSError:
            return self.reply(502, {"error": f"{name} timed out or disconnected."})
        except (KeyError, ValueError, TypeError):
            return self.reply(502, {"error": "The model did not return a valid move."})
        self.reply(200, {"id": move})

    def get_openrouter_key(self, *, allow_server_key=False):
        local = self.is_loopback_request()
        # A hosted browser supplies its own key. Its origin may differ from Host behind a proxy.
        secure_page = (self.headers.get("Origin", "").startswith("https://")
                       and self.headers.get("Sec-Fetch-Site") == "same-origin")
        if not local and not secure_page:
            self.reply(403, {"error": "Open the game over HTTPS or on localhost to use OpenRouter."})
            return ""
        key = self.headers.get("X-OpenRouter-Key", "").strip()
        if local and allow_server_key and not key:
            key = OPENROUTER_API_KEY
        if not key:
            self.reply(503, {"error": "Add an OpenRouter API key in Connections to use Jev."})
            return ""
        if len(key) > 512 or any(not 33 <= ord(char) <= 126 for char in key):
            self.reply(400, {"error": "Invalid OpenRouter API key."})
            return ""
        return key

    def validate_openrouter_key(self):
        key = self.get_openrouter_key()
        if not key:
            return
        try:
            result = openrouter({
                "state": "Tetris Arena connection check",
                "questions": {"check": {
                    "type": "choice",
                    "instructions": "Choose Ready.",
                    "criteria": {"Ready": "Connection check", "Other": "Other"},
                }},
            }, key)
            if result["answers"]["check"]["choice"] not in ("Ready", "Other"):
                raise ValueError("Invalid choice")
        except HTTPError as e:
            detail = OPENROUTER_ERRORS.get(e.code, f"OpenRouter returned HTTP {e.code}.")
            return self.reply(502, {"error": detail})
        except OSError:
            return self.reply(502, {"error": "OpenRouter timed out or disconnected. Try again."})
        except (KeyError, ValueError, TypeError):
            return self.reply(502, {"error": "OpenRouter did not return a valid TypeSafe Jev 1.14 decision."})
        self.reply(200, {"model": JEV_MODEL})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    bind_address = os.getenv("TETRIS_BIND_ADDRESS", "0.0.0.0")
    with ThreadingHTTPServer((bind_address, port), Handler) as server:
        print(f"Tetris: http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

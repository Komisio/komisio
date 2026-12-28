"""Loopback-only CLIP image encoder. Input is fixed-size RGB, never stored."""
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path

import numpy as np
import onnxruntime as rt

MODEL_ID = "clip-vit-b32-int8-v1"
DIGEST = "0ab0c1b3ace708e539633af1744d5a95247fe4e14d3e08ff197ef82a6cb9bd93"
SIZE = 224 * 224 * 3


def load():
    model = Path(os.environ["KOMISIO_CLIP_MODEL"])
    with model.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != DIGEST:
            raise ValueError("Unexpected CLIP model")
    options = rt.SessionOptions()
    options.intra_op_num_threads = 2
    return rt.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def encode(model, data):
    pixels = np.frombuffer(data, dtype=np.uint8).reshape(224, 224, 3) / 255.0
    pixels = (pixels - [0.48145466, 0.4578275, 0.40821073]) / [0.26862954, 0.26130258, 0.27577711]
    tensor = pixels.transpose(2, 0, 1)[None].astype(np.float32)
    result = model.run(["image_embeds"], {"pixel_values": tensor})[0][0]
    length = np.linalg.norm(result)
    if result.shape != (512,) or not np.isfinite(length) or length <= 0:
        raise ValueError("Invalid image vector")
    return (result / length).tolist()


class Encoder(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        self.connection.settimeout(8)
        if self.path != "/encode" or not hmac.compare_digest(
            self.headers.get("Authorization", "").encode(), self.server.auth
        ):
            self.send_error(403)
            return
        if self.headers.get("Content-Length") != str(SIZE) or self.headers.get("Transfer-Encoding"):
            self.send_error(400)
            return
        try:
            vector = encode(self.server.model, self.rfile.read(SIZE))
            body = json.dumps({"model": MODEL_ID, "vector": vector}).encode()
        except Exception:
            self.send_error(422)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    token = os.environ["KOMISIO_CLIP_TOKEN"].strip()
    if len(token) < 32:
        raise ValueError("Set a dedicated CLIP service token")
    with HTTPServer(("127.0.0.1", int(os.getenv("KOMISIO_CLIP_PORT", "8791"))), Encoder) as server:
        server.auth = ("Bearer " + token).encode()
        server.model = load()
        server.serve_forever()

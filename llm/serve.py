# Mandate LLM — Qwen3-8B behind vLLM's OpenAI-compatible server, on Modal.
#
#   modal deploy serve.py      # prints https://<workspace>--mandate-llm-serve.modal.run
#
# The backend talks to it with any OpenAI client:
#   LLM_BASE_URL=https://<workspace>--mandate-llm-serve.modal.run/v1
#   LLM_API_KEY=<the key stored in the `mandate-llm` Modal secret>
#   LLM_MODEL=qwen3-8b
#
# Based on Modal's official vLLM example (modal-examples, 06_gpu_and_ml/
# llm-serving/vllm_inference.py, Dec 2026: same image, vLLM pin and cache
# volumes). One deliberate difference: that example uses `@app.server`, which
# answers 503 while no container is running, so every client would need its own
# retry-until-warm loop. We use `@app.function` + `@modal.web_server`, which
# holds a request during a cold start and forwards it once vLLM is listening,
# so a plain OpenAI client works against a scaled-to-zero deployment.
#
# Nothing Modal-specific leaks into the API: auth is vLLM's own Bearer-token
# check (`--api-key`), so the same client code works against Ollama or any
# other OpenAI-compatible server.

import json
import os
import subprocess

import modal

APP_NAME = "mandate-llm"

MODEL_NAME = "Qwen/Qwen3-8B"
MODEL_REVISION = "b968826d9c46dd6066d109eabc6255188de91218"  # pin: repos change under you
SERVED_MODEL_NAMES = ["qwen3-8b", MODEL_NAME]  # LLM_MODEL may be either

# A10G = 24 GB (≈22.5 GiB usable). bf16 weights take ≈15.3 GiB; at 0.92 GPU
# memory utilization that leaves ≈4 GiB of KV cache. Qwen3-8B needs ≈144 KiB of
# KV per token (36 layers × 8 KV heads × 128 dims × K+V × 2 bytes), so ≈28k
# tokens fit in total: one 16k-token context with headroom for a few
# concurrent shorter ones. Mandate prompts (schema + tools + history) are a few
# thousand tokens, so 16k is plenty.
MAX_MODEL_LEN = 16384
GPU_MEMORY_UTILIZATION = 0.92
MAX_NUM_SEQS = 16  # small batch → smaller CUDA-graph footprint on a 24 GB card

GPU = "A10G"
MINUTES = 60
VLLM_PORT = 8000
SCALEDOWN_WINDOW = 5 * MINUTES  # idle time before the GPU container shuts down

# Skip torch.compile / CUDA-graph capture for faster cold starts at some
# throughput cost. We scale to zero, so cold starts matter, but the compile
# artifacts are cached in a Volume after the first boot, so we keep it off.
FAST_BOOT = False

SECRET_NAME = "mandate-llm"  # must contain LLM_API_KEY

vllm_image = (
    modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
    .entrypoint([])
    .uv_pip_install("vllm==0.21.0", "transformers==5.8.1")
    .env(
        {
            "HF_XET_HIGH_PERFORMANCE": "1",  # faster model downloads
            "VLLM_LOG_STATS_INTERVAL": "10",
        }
    )
)

hf_cache_vol = modal.Volume.from_name("huggingface-cache", create_if_missing=True)
vllm_cache_vol = modal.Volume.from_name("vllm-cache", create_if_missing=True)

app = modal.App(APP_NAME)


def vllm_command() -> list[str]:
    """The `vllm serve` command line. No secrets in here: the API key is passed
    via the VLLM_API_KEY environment variable so it never shows up in logs."""
    cmd = [
        "vllm",
        "serve",
        MODEL_NAME,
        "--revision",
        MODEL_REVISION,
        "--served-model-name",
        *SERVED_MODEL_NAMES,
        "--host",
        "0.0.0.0",
        "--port",
        str(VLLM_PORT),
        "--uvicorn-log-level=info",
        "--max-model-len",
        str(MAX_MODEL_LEN),
        "--gpu-memory-utilization",
        str(GPU_MEMORY_UTILIZATION),
        "--max-num-seqs",
        str(MAX_NUM_SEQS),
        "--tensor-parallel-size",
        "1",
        "--enforce-eager" if FAST_BOOT else "--no-enforce-eager",
        # Tool calling: Qwen3 emits Hermes-style <tool_call> blocks.
        "--enable-auto-tool-choice",
        "--tool-call-parser",
        "hermes",
        # Thinking: off unless a request opts in with
        #   extra_body={"chat_template_kwargs": {"enable_thinking": true}}
        # in which case the reasoning comes back in `message.reasoning`.
        "--reasoning-parser",
        "qwen3",
        "--default-chat-template-kwargs",
        json.dumps({"enable_thinking": False}),
        # Qwen's recommended sampling for non-thinking mode; requests can override.
        "--override-generation-config",
        json.dumps({"temperature": 0.7, "top_p": 0.8, "top_k": 20}),
    ]
    # JSON-schema output (`response_format: {type: "json_schema", ...}`) needs no
    # flag: vLLM's structured-output backend is on by default.
    return cmd


@app.function(
    image=vllm_image,
    gpu=GPU,
    secrets=[modal.Secret.from_name(SECRET_NAME, required_keys=["LLM_API_KEY"])],
    volumes={
        "/root/.cache/huggingface": hf_cache_vol,
        "/root/.cache/vllm": vllm_cache_vol,
    },
    scaledown_window=SCALEDOWN_WINDOW,
    min_containers=0,  # scale to zero: no GPU billed while idle
    max_containers=1,  # never fan out to several GPUs on our credit
    timeout=10 * MINUTES,
)
@modal.concurrent(max_inputs=MAX_NUM_SEQS)
@modal.web_server(port=VLLM_PORT, startup_timeout=10 * MINUTES)
def serve():
    cmd = vllm_command()
    print(*cmd)
    env = {**os.environ, "VLLM_API_KEY": os.environ["LLM_API_KEY"]}
    subprocess.Popen(cmd, env=env)

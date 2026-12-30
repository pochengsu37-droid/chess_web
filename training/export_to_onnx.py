#!/usr/bin/env python3
"""Convert a portable Flax .npz checkpoint into ONNX via PyTorch.

Maps NHWC Flax Conv/BatchNorm/Dense weights into an exact equivalent NCHW
PyTorch module, including permuting the flattened NHWC->NCHW input weights of
`policy_fc` and `value_fc1` so no extra transpose op is needed in the ONNX graph.

ONNX signature:
  Input:   board          float32 (B, 18, 8, 8)
  Outputs: policy_logits  float32 (B, num_moves)
           value          float32 (B, 1)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


class ResBlockTorch(nn.Module):
    def __init__(self, channels: int):
        super().__init__()
        self.conv1 = nn.Conv2d(channels, channels, 3, padding=1, bias=False)
        self.bn1 = nn.BatchNorm2d(channels, eps=1e-5)
        self.conv2 = nn.Conv2d(channels, channels, 3, padding=1, bias=False)
        self.bn2 = nn.BatchNorm2d(channels, eps=1e-5)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.relu(self.bn1(self.conv1(x)))
        h = self.bn2(self.conv2(h))
        return F.relu(x + h)


class ChessResNetTorch(nn.Module):
    def __init__(self, num_blocks: int = 10, channels: int = 128, num_moves: int = 1880, num_planes: int = 18):
        super().__init__()
        self.stem_conv = nn.Conv2d(num_planes, channels, 3, padding=1, bias=False)
        self.stem_bn = nn.BatchNorm2d(channels, eps=1e-5)
        self.blocks = nn.ModuleList([ResBlockTorch(channels) for _ in range(num_blocks)])

        self.policy_conv = nn.Conv2d(channels, 16, 1, bias=False)
        self.policy_bn = nn.BatchNorm2d(16, eps=1e-5)
        self.policy_fc = nn.Linear(16 * 64, num_moves)

        self.value_conv = nn.Conv2d(channels, 4, 1, bias=False)
        self.value_bn = nn.BatchNorm2d(4, eps=1e-5)
        self.value_fc1 = nn.Linear(4 * 64, 128)
        self.value_fc2 = nn.Linear(128, 1)

    def forward(self, x: torch.Tensor):
        h = F.relu(self.stem_bn(self.stem_conv(x)))
        for blk in self.blocks:
            h = blk(h)

        p = F.relu(self.policy_bn(self.policy_conv(h)))
        p = p.flatten(1)
        policy_logits = self.policy_fc(p)

        v = F.relu(self.value_bn(self.value_conv(h)))
        v = v.flatten(1)
        v = F.relu(self.value_fc1(v))
        value = torch.tanh(self.value_fc2(v))
        return policy_logits, value


def _copy_conv(torch_conv: nn.Conv2d, flax_kernel: np.ndarray) -> None:
    # Flax: (H, W, Cin, Cout) -> PyTorch: (Cout, Cin, H, W)
    w = np.transpose(flax_kernel, (3, 2, 0, 1))
    torch_conv.weight.data.copy_(torch.from_numpy(np.ascontiguousarray(w)))


def _copy_bn(torch_bn: nn.BatchNorm2d, data: np.lib.npyio.NpzFile, prefix: str) -> None:
    torch_bn.weight.data.copy_(torch.from_numpy(data[f"params/{prefix}/scale"]))
    torch_bn.bias.data.copy_(torch.from_numpy(data[f"params/{prefix}/bias"]))
    torch_bn.running_mean.copy_(torch.from_numpy(data[f"batch_stats/{prefix}/mean"]))
    torch_bn.running_var.copy_(torch.from_numpy(data[f"batch_stats/{prefix}/var"]))


def _copy_dense_after_nhwc_flatten(
    torch_fc: nn.Linear, flax_kernel: np.ndarray, flax_bias: np.ndarray, channels: int
) -> None:
    # Flax flattened (H, W, C) -> PyTorch flattens (C, H, W).
    out_dim = flax_kernel.shape[1]
    w = flax_kernel.reshape(8, 8, channels, out_dim).transpose(3, 2, 0, 1).reshape(out_dim, channels * 64)
    torch_fc.weight.data.copy_(torch.from_numpy(np.ascontiguousarray(w)))
    torch_fc.bias.data.copy_(torch.from_numpy(np.ascontiguousarray(flax_bias)))


def _copy_dense(torch_fc: nn.Linear, flax_kernel: np.ndarray, flax_bias: np.ndarray) -> None:
    w = np.transpose(flax_kernel, (1, 0))
    torch_fc.weight.data.copy_(torch.from_numpy(np.ascontiguousarray(w)))
    torch_fc.bias.data.copy_(torch.from_numpy(np.ascontiguousarray(flax_bias)))


def load_flax_into_torch(model: ChessResNetTorch, ckpt_path: Path, num_blocks: int) -> None:
    with np.load(ckpt_path) as data:
        _copy_conv(model.stem_conv, data["params/stem_conv/kernel"])
        _copy_bn(model.stem_bn, data, "stem_bn")

        for i in range(num_blocks):
            blk = model.blocks[i]
            p = f"res_block_{i}"
            _copy_conv(blk.conv1, data[f"params/{p}/conv1/kernel"])
            _copy_bn(blk.bn1, data, f"{p}/bn1")
            _copy_conv(blk.conv2, data[f"params/{p}/conv2/kernel"])
            _copy_bn(blk.bn2, data, f"{p}/bn2")

        _copy_conv(model.policy_conv, data["params/policy_conv/kernel"])
        _copy_bn(model.policy_bn, data, "policy_bn")
        _copy_dense_after_nhwc_flatten(
            model.policy_fc, data["params/policy_fc/kernel"], data["params/policy_fc/bias"], channels=16
        )

        _copy_conv(model.value_conv, data["params/value_conv/kernel"])
        _copy_bn(model.value_bn, data, "value_bn")
        _copy_dense_after_nhwc_flatten(
            model.value_fc1, data["params/value_fc1/kernel"], data["params/value_fc1/bias"], channels=4
        )
        _copy_dense(model.value_fc2, data["params/value_fc2/kernel"], data["params/value_fc2/bias"])


def verify_against_jax(torch_model: ChessResNetTorch, ckpt_path: Path, cfg: dict) -> None:
    try:
        import jax
        import jax.numpy as jnp
        from train_tpu_jax import ChessResNet, load_checkpoint_npz
    except Exception:
        print("Skipping JAX parity check (jax/flax not imported).")
        return

    rng = np.random.default_rng(0)
    x_nchw = rng.standard_normal((2, cfg["num_planes"], 8, 8)).astype(np.float32)
    x_nhwc = np.transpose(x_nchw, (0, 2, 3, 1))

    with torch.no_grad():
        tp, tv = torch_model(torch.from_numpy(x_nchw))
        tp, tv = tp.numpy(), tv.numpy()

    j_model = ChessResNet(
        num_blocks=cfg["num_blocks"],
        channels=cfg["channels"],
        num_moves=cfg["num_moves"],
        dtype=jnp.float32,
    )
    params, bs = load_checkpoint_npz(ckpt_path)
    jp, jv = j_model.apply({"params": params, "batch_stats": bs}, jnp.asarray(x_nhwc), train=False)
    jp, jv = np.asarray(jp), np.asarray(jv)

    p_diff = float(np.max(np.abs(tp - jp)))
    v_diff = float(np.max(np.abs(tv - jv)))
    print(f"JAX vs PyTorch parity check: max|policy|={p_diff:.2e}, max|value|={v_diff:.2e}")


def maybe_convert_fp16(onnx_path: Path) -> Path:
    try:
        import onnx
        from onnxconverter_common import float16
    except Exception:
        print("onnxconverter_common not installed; keeping fp32 ONNX model.")
        return onnx_path

    fp16_path = onnx_path.with_name(onnx_path.stem + ".fp16.onnx")
    model = onnx.load(str(onnx_path))
    model_fp16 = float16.convert_float_to_float16(model, keep_io_types=True)
    onnx.save(model_fp16, str(fp16_path))
    print(f"Saved fp16 ONNX model -> {fp16_path} ({fp16_path.stat().st_size / 1e6:.2f} MB)")
    return fp16_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Export a Flax .npz chess checkpoint to ONNX.")
    parser.add_argument("--ckpt", required=True, help="Path to ckpt_best.npz or ckpt_latest.npz")
    parser.add_argument("--config", default=None, help="Path to config.json (defaults to ckpt dir)")
    parser.add_argument("--out", required=True, help="Output .onnx path")
    parser.add_argument("--fp16", action="store_true", help="Also emit an fp16 ONNX file if onnxconverter_common is installed")
    parser.add_argument("--verify-jax", action="store_true", help="Check numerical parity against JAX/Flax")
    args = parser.parse_args()

    ckpt_path = Path(args.ckpt)
    cfg_path = Path(args.config) if args.config else ckpt_path.parent / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    model = ChessResNetTorch(
        num_blocks=cfg["num_blocks"],
        channels=cfg["channels"],
        num_moves=cfg["num_moves"],
        num_planes=cfg.get("num_planes", 18),
    )
    load_flax_into_torch(model, ckpt_path, cfg["num_blocks"])
    model.eval()

    if args.verify_jax:
        verify_against_jax(model, ckpt_path, cfg)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    dummy = torch.zeros(1, cfg.get("num_planes", 18), 8, 8, dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy,
        str(out_path),
        input_names=["board"],
        output_names=["policy_logits", "value"],
        dynamic_axes={
            "board": {0: "batch"},
            "policy_logits": {0: "batch"},
            "value": {0: "batch"},
        },
        opset_version=17,
    )
    print(f"Saved ONNX model -> {out_path} ({out_path.stat().st_size / 1e6:.2f} MB)")

    if args.fp16:
        maybe_convert_fp16(out_path)

    try:
        import onnxruntime as ort
        sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
        logits, val = sess.run(None, {"board": np.zeros((1, cfg.get("num_planes", 18), 8, 8), dtype=np.float32)})
        print(f"ONNX Runtime sanity check OK: policy_logits={logits.shape}, value={val.shape}")
    except Exception:
        print("Skipping ONNX Runtime sanity check (onnxruntime not installed).")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""JAX / Flax + Optax training script for Google Colab TPU v5e-1.

Supports:
  - Stage 1 (--mode pretrain): Train 10x128 Policy+Value ResNet from scratch on TWIC + Lichess shards.
  - Stage 2 (--mode finetune --init-ckpt PATH): Fine-tune the base checkpoint on a single player's shards.

Compact uint8 board tensors are transferred to the TPU and unpacked in JAX inside
the JIT step (17x less host-to-TPU bandwidth than sending float32 planes).
Checkpoints are saved as portable pure-NumPy .npz files for easy PyTorch ONNX export.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

import jax
import jax.numpy as jnp
from flax import linen as nn
from flax import traverse_util
import optax


def unpack_planes_jax(squares: jax.Array, meta: jax.Array, dtype=jnp.bfloat16) -> jax.Array:
    """Unpack compact (B, 64) uint8 + (B, 3) uint8 -> (B, 8, 8, 18) on TPU."""
    bsz = squares.shape[0]
    grid = squares.reshape((bsz, 8, 8))

    # Planes 0..11: us (1..6) and them (7..12)
    piece_ids = jnp.arange(1, 13, dtype=jnp.uint8)[None, None, None, :]
    piece_planes = (grid[:, :, :, None] == piece_ids).astype(dtype)

    # Planes 12..15: castling bits broadcast to (B, 8, 8)
    castling = meta[:, 0]
    bits = jnp.arange(4, dtype=jnp.uint8)[None, :]
    castle_vals = ((castling[:, None] >> bits) & 1).astype(dtype)
    castle_planes = jnp.broadcast_to(castle_vals[:, None, None, :], (bsz, 8, 8, 4))

    # Plane 16: en passant square one-hot (all zeros when ep == 255)
    ep = meta[:, 1]
    sq_idx = jnp.arange(64, dtype=jnp.uint8)[None, :]
    ep_plane = (sq_idx == ep[:, None]).reshape((bsz, 8, 8, 1)).astype(dtype)

    # Plane 17: halfmove clock normalized to [0, 1]
    hmc = (jnp.minimum(meta[:, 2], 100).astype(jnp.float32) / 100.0).astype(dtype)
    hmc_plane = jnp.broadcast_to(hmc[:, None, None, None], (bsz, 8, 8, 1))

    return jnp.concatenate([piece_planes, castle_planes, ep_plane, hmc_plane], axis=-1)


class ResBlock(nn.Module):
    channels: int
    dtype: jnp.dtype = jnp.bfloat16

    @nn.compact
    def __call__(self, x: jax.Array, train: bool) -> jax.Array:
        h = nn.Conv(
            self.channels, (3, 3), padding="SAME", use_bias=False,
            dtype=self.dtype, param_dtype=jnp.float32, name="conv1",
        )(x)
        h = nn.BatchNorm(
            use_running_average=not train, momentum=0.99, epsilon=1e-5,
            dtype=self.dtype, param_dtype=jnp.float32, name="bn1",
        )(h)
        h = nn.relu(h)

        h = nn.Conv(
            self.channels, (3, 3), padding="SAME", use_bias=False,
            dtype=self.dtype, param_dtype=jnp.float32, name="conv2",
        )(h)
        h = nn.BatchNorm(
            use_running_average=not train, momentum=0.99, epsilon=1e-5,
            dtype=self.dtype, param_dtype=jnp.float32, name="bn2",
        )(h)
        return nn.relu(x + h)


class ChessResNet(nn.Module):
    num_blocks: int = 10
    channels: int = 128
    num_moves: int = 1880
    dtype: jnp.dtype = jnp.bfloat16

    @nn.compact
    def __call__(self, x: jax.Array, train: bool) -> Tuple[jax.Array, jax.Array]:
        h = nn.Conv(
            self.channels, (3, 3), padding="SAME", use_bias=False,
            dtype=self.dtype, param_dtype=jnp.float32, name="stem_conv",
        )(x)
        h = nn.BatchNorm(
            use_running_average=not train, momentum=0.99, epsilon=1e-5,
            dtype=self.dtype, param_dtype=jnp.float32, name="stem_bn",
        )(h)
        h = nn.relu(h)

        for i in range(self.num_blocks):
            h = ResBlock(self.channels, dtype=self.dtype, name=f"res_block_{i}")(h, train=train)

        # Policy head
        p = nn.Conv(
            16, (1, 1), padding="SAME", use_bias=False,
            dtype=self.dtype, param_dtype=jnp.float32, name="policy_conv",
        )(h)
        p = nn.BatchNorm(
            use_running_average=not train, momentum=0.99, epsilon=1e-5,
            dtype=self.dtype, param_dtype=jnp.float32, name="policy_bn",
        )(p)
        p = nn.relu(p)
        p = p.reshape((p.shape[0], -1))
        policy_logits = nn.Dense(
            self.num_moves, dtype=jnp.float32, param_dtype=jnp.float32, name="policy_fc"
        )(p)

        # Value head
        v = nn.Conv(
            4, (1, 1), padding="SAME", use_bias=False,
            dtype=self.dtype, param_dtype=jnp.float32, name="value_conv",
        )(h)
        v = nn.BatchNorm(
            use_running_average=not train, momentum=0.99, epsilon=1e-5,
            dtype=self.dtype, param_dtype=jnp.float32, name="value_bn",
        )(v)
        v = nn.relu(v)
        v = v.reshape((v.shape[0], -1))
        v = nn.Dense(128, dtype=self.dtype, param_dtype=jnp.float32, name="value_fc1")(v)
        v = nn.relu(v)
        value = nn.tanh(
            nn.Dense(1, dtype=jnp.float32, param_dtype=jnp.float32, name="value_fc2")(v)
        )
        return policy_logits, value


def save_checkpoint_npz(path: Path, params, batch_stats, config: Dict) -> None:
    """Save Flax params and batch_stats into a portable pure-NumPy .npz file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    arrays: Dict[str, np.ndarray] = {}
    for k, v in traverse_util.flatten_dict(params, sep="/").items():
        arrays[f"params/{k}"] = np.asarray(jax.device_get(v), dtype=np.float32)
    for k, v in traverse_util.flatten_dict(batch_stats, sep="/").items():
        arrays[f"batch_stats/{k}"] = np.asarray(jax.device_get(v), dtype=np.float32)
    np.savez(path, **arrays)
    (path.parent / "config.json").write_text(json.dumps(config, indent=2), encoding="utf-8")


def load_checkpoint_npz(path: Path):
    """Load portable .npz checkpoint back into Flax nested dicts."""
    data = np.load(path)
    params_flat = {}
    bn_flat = {}
    for key in data.files:
        if key.startswith("params/"):
            params_flat[tuple(key[len("params/"):].split("/"))] = jnp.asarray(data[key], dtype=jnp.float32)
        elif key.startswith("batch_stats/"):
            bn_flat[tuple(key[len("batch_stats/"):].split("/"))] = jnp.asarray(data[key], dtype=jnp.float32)
    return traverse_util.unflatten_dict(params_flat), traverse_util.unflatten_dict(bn_flat)


def list_shards(data_dir: Path, prefix: str) -> List[Path]:
    shards = sorted(data_dir.glob(f"{prefix}_*.npz"))
    if not shards:
        raise FileNotFoundError(f"No {prefix}_*.npz shards found in {data_dir}")
    return shards


def load_shard(path: Path) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    with np.load(path) as d:
        return (
            d["squares"],
            d["meta"],
            d["move_id"].astype(np.int32),
            d["value"].astype(np.float32),
        )


def count_total_steps(train_shards: List[Path], batch_size: int, epochs: int) -> int:
    """Count exact fixed-batch steps per epoch (drop_last=True per shard)."""
    steps_per_epoch = 0
    for p in train_shards:
        with np.load(p) as d:
            n = d["move_id"].shape[0]
            steps_per_epoch += n // batch_size
    return max(1, steps_per_epoch * epochs)


def make_schedule(base_lr: float, total_steps: int, warmup_steps: int):
    warmup = max(1, min(warmup_steps, max(1, total_steps // 10)))
    if total_steps <= warmup + 1:
        return optax.constant_schedule(base_lr)
    return optax.warmup_cosine_decay_schedule(
        init_value=base_lr * 0.05,
        peak_value=base_lr,
        warmup_steps=warmup,
        decay_steps=total_steps,
        end_value=base_lr * 0.05,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Policy+Value ChessResNet on Colab TPU v5e-1.")
    parser.add_argument("--mode", choices=["pretrain", "finetune"], default="pretrain")
    parser.add_argument("--data-dir", required=True, help="Directory containing train_*.npz / val_*.npz / manifest.json")
    parser.add_argument("--out-dir", required=True, help="Directory to save checkpoints and metrics")
    parser.add_argument("--init-ckpt", default=None, help="Path to Stage 1 .npz checkpoint (required for finetune)")
    parser.add_argument("--num-blocks", type=int, default=10)
    parser.add_argument("--channels", type=int, default=128)
    parser.add_argument("--epochs", type=int, default=None, help="Default: 5 (pretrain), 3 (finetune)")
    parser.add_argument("--batch-size", type=int, default=None, help="Default: 1024 (pretrain), 256 (finetune)")
    parser.add_argument("--lr", type=float, default=None, help="Default: 1e-3 (pretrain), 1e-4 (finetune)")
    parser.add_argument("--weight-decay", type=float, default=1e-4)
    parser.add_argument("--value-weight", type=float, default=0.5)
    parser.add_argument("--grad-clip", type=float, default=1.0)
    parser.add_argument("--warmup-steps", type=int, default=200)
    parser.add_argument("--freeze-bn", action="store_true", help="Keep BatchNorm running stats frozen during finetune")
    parser.add_argument("--dtype", choices=["bfloat16", "float32"], default="bfloat16")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    is_ft = args.mode == "finetune"
    epochs = args.epochs if args.epochs is not None else (3 if is_ft else 5)
    batch_size = args.batch_size if args.batch_size is not None else (256 if is_ft else 1024)
    lr = args.lr if args.lr is not None else (1e-4 if is_ft else 1e-3)
    compute_dtype = jnp.bfloat16 if args.dtype == "bfloat16" else jnp.float32

    if is_ft and not args.init_ckpt:
        raise ValueError("--init-ckpt is required when --mode finetune")

    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest_path = data_dir / "manifest.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        num_moves = int(manifest["num_moves"])
    else:
        vocab_path = data_dir / "move_vocab.json"
        if not vocab_path.exists():
            raise FileNotFoundError(f"Expected manifest.json or move_vocab.json in {data_dir}")
        num_moves = len(json.loads(vocab_path.read_text(encoding="utf-8")))

    train_shards = list_shards(data_dir, "train")
    val_shards = list_shards(data_dir, "val")

    print(f"JAX devices: {jax.devices()}")
    print(
        f"[{args.mode}] num_blocks={args.num_blocks}, channels={args.channels}, "
        f"num_moves={num_moves}, dtype={args.dtype}\n"
        f"  train_shards={len(train_shards)}, val_shards={len(val_shards)}\n"
        f"  epochs={epochs}, batch_size={batch_size}, lr={lr}, value_weight={args.value_weight}"
    )

    model = ChessResNet(
        num_blocks=args.num_blocks,
        channels=args.channels,
        num_moves=num_moves,
        dtype=compute_dtype,
    )

    rng = jax.random.PRNGKey(args.seed)
    dummy_x = jnp.zeros((batch_size, 8, 8, 18), dtype=compute_dtype)
    variables = model.init(rng, dummy_x, train=True)
    params = variables["params"]
    batch_stats = variables["batch_stats"]

    if args.init_ckpt:
        print(f"Loading initial checkpoint from {args.init_ckpt}...")
        params, batch_stats = load_checkpoint_npz(Path(args.init_ckpt))

    param_count = sum(int(np.prod(x.shape)) for x in jax.tree_util.tree_leaves(params))
    print(f"Model parameters: {param_count:,}")

    total_steps = count_total_steps(train_shards, batch_size, epochs)
    schedule = make_schedule(lr, total_steps, args.warmup_steps)
    optimizer = optax.chain(
        optax.clip_by_global_norm(args.grad_clip),
        optax.adamw(learning_rate=schedule, weight_decay=args.weight_decay),
    )
    opt_state = optimizer.init(params)

    value_weight = args.value_weight
    update_bn = not (is_ft and args.freeze_bn)

    @jax.jit
    def train_step(params, batch_stats, opt_state, sq, mt, mv, vl):
        x = unpack_planes_jax(sq, mt, dtype=compute_dtype)

        def loss_fn(p):
            if update_bn:
                (logits, val_pred), updates = model.apply(
                    {"params": p, "batch_stats": batch_stats},
                    x, train=True, mutable=["batch_stats"],
                )
                new_bs = updates["batch_stats"]
            else:
                logits, val_pred = model.apply(
                    {"params": p, "batch_stats": batch_stats},
                    x, train=False,
                )
                new_bs = batch_stats
            policy_loss = optax.softmax_cross_entropy_with_integer_labels(logits, mv).mean()
            value_loss = jnp.mean((val_pred.squeeze(-1) - vl) ** 2)
            loss = policy_loss + value_weight * value_loss
            top1 = jnp.mean(jnp.argmax(logits, axis=-1) == mv)
            return loss, (new_bs, policy_loss, value_loss, top1)

        (loss, (new_bs, p_loss, v_loss, top1)), grads = jax.value_and_grad(loss_fn, has_aux=True)(params)
        updates, new_opt_state = optimizer.update(grads, opt_state, params)
        new_params = optax.apply_updates(params, updates)
        return new_params, new_bs, new_opt_state, loss, p_loss, v_loss, top1

    @jax.jit
    def eval_step(params, batch_stats, sq, mt, mv, vl):
        x = unpack_planes_jax(sq, mt, dtype=compute_dtype)
        logits, val_pred = model.apply(
            {"params": params, "batch_stats": batch_stats},
            x, train=False,
        )
        p_loss = optax.softmax_cross_entropy_with_integer_labels(logits, mv).mean()
        v_loss = jnp.mean((val_pred.squeeze(-1) - vl) ** 2)
        loss = p_loss + value_weight * v_loss
        top1 = jnp.mean(jnp.argmax(logits, axis=-1) == mv)
        top3 = jnp.mean(jnp.any(jax.lax.top_k(logits, 3)[1] == mv[:, None], axis=-1))
        return loss, p_loss, v_loss, top1, top3

    def run_validation() -> Dict[str, float]:
        tot_loss = tot_p = tot_v = tot_t1 = tot_t3 = 0.0
        batches = 0
        for vp in val_shards:
            sq_all, mt_all, mv_all, vl_all = load_shard(vp)
            n_batches = sq_all.shape[0] // batch_size
            for i in range(n_batches):
                s = i * batch_size
                e = s + batch_size
                l, pl, vl, t1, t3 = eval_step(
                    params, batch_stats,
                    jnp.asarray(sq_all[s:e]),
                    jnp.asarray(mt_all[s:e]),
                    jnp.asarray(mv_all[s:e]),
                    jnp.asarray(vl_all[s:e]),
                )
                tot_loss += float(l)
                tot_p += float(pl)
                tot_v += float(vl)
                tot_t1 += float(t1)
                tot_t3 += float(t3)
                batches += 1
        if batches == 0:
            return {"loss": math.nan, "policy_loss": math.nan, "value_mse": math.nan, "top1": 0.0, "top3": 0.0}
        return {
            "loss": tot_loss / batches,
            "policy_loss": tot_p / batches,
            "value_mse": tot_v / batches,
            "top1": tot_t1 / batches,
            "top3": tot_t3 / batches,
        }

    config = {
        "num_blocks": args.num_blocks,
        "channels": args.channels,
        "num_moves": num_moves,
        "num_planes": 18,
        "mode": args.mode,
    }

    py_rng = np.random.default_rng(args.seed)
    best_val_loss = float("inf")
    global_step = 0
    history: List[Dict[str, float]] = []

    for epoch in range(1, epochs + 1):
        ep_t0 = time.time()
        shard_order = list(train_shards)
        py_rng.shuffle(shard_order)

        ep_loss = ep_p = ep_v = ep_t1 = 0.0
        ep_batches = 0

        for shard_idx, sp in enumerate(shard_order, start=1):
            sq_all, mt_all, mv_all, vl_all = load_shard(sp)
            perm = py_rng.permutation(sq_all.shape[0])
            n_batches = sq_all.shape[0] // batch_size
            for i in range(n_batches):
                idx = perm[i * batch_size:(i + 1) * batch_size]
                params, batch_stats, opt_state, l, pl, vl, t1 = train_step(
                    params, batch_stats, opt_state,
                    jnp.asarray(sq_all[idx]),
                    jnp.asarray(mt_all[idx]),
                    jnp.asarray(mv_all[idx]),
                    jnp.asarray(vl_all[idx]),
                )
                ep_loss += float(l)
                ep_p += float(pl)
                ep_v += float(vl)
                ep_t1 += float(t1)
                ep_batches += 1
                global_step += 1

            if len(shard_order) > 1:
                save_checkpoint_npz(out_dir / "ckpt_latest.npz", params, batch_stats, config)
                print(
                    f"  Epoch {epoch}/{epochs} shard {shard_idx}/{len(shard_order)} "
                    f"({sp.name}) step={global_step}/{total_steps}"
                )

        val_metrics = run_validation()
        elapsed = time.time() - ep_t0
        tr_loss = ep_loss / max(1, ep_batches)
        tr_p = ep_p / max(1, ep_batches)
        tr_v = ep_v / max(1, ep_batches)
        tr_t1 = ep_t1 / max(1, ep_batches)

        row = {
            "epoch": epoch,
            "step": global_step,
            "train_loss": tr_loss,
            "train_policy_loss": tr_p,
            "train_value_mse": tr_v,
            "train_top1": tr_t1,
            "val_loss": val_metrics["loss"],
            "val_policy_loss": val_metrics["policy_loss"],
            "val_value_mse": val_metrics["value_mse"],
            "val_top1": val_metrics["top1"],
            "val_top3": val_metrics["top3"],
            "seconds": round(elapsed, 1),
        }
        history.append(row)
        print(
            f"[Epoch {epoch}/{epochs}] ({elapsed:.1f}s) "
            f"train: loss={tr_loss:.4f} p={tr_p:.4f} v={tr_v:.4f} top1={tr_t1*100:.1f}% | "
            f"val: loss={val_metrics['loss']:.4f} p={val_metrics['policy_loss']:.4f} "
            f"v={val_metrics['value_mse']:.4f} top1={val_metrics['top1']*100:.1f}% "
            f"top3={val_metrics['top3']*100:.1f}%"
        )

        save_checkpoint_npz(out_dir / "ckpt_latest.npz", params, batch_stats, config)
        if not math.isnan(val_metrics["loss"]) and val_metrics["loss"] < best_val_loss:
            best_val_loss = val_metrics["loss"]
            save_checkpoint_npz(out_dir / "ckpt_best.npz", params, batch_stats, config)
            print(f"  -> Saved new best checkpoint (val_loss={best_val_loss:.4f})")

        (out_dir / "metrics.json").write_text(json.dumps(history, indent=2), encoding="utf-8")

    # Copy vocab alongside checkpoint for self-contained export.
    vocab_src = data_dir / "move_vocab.json"
    if vocab_src.exists():
        (out_dir / "move_vocab.json").write_text(vocab_src.read_text(encoding="utf-8"), encoding="utf-8")

    print(f"Training complete. Best val_loss={best_val_loss:.4f}. Saved to {out_dir}")


if __name__ == "__main__":
    main()

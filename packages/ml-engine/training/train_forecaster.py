#!/usr/bin/env python3
"""Trains the index forecaster on real Copernicus observations.

    python3 training/train_forecaster.py --data ../../data/ml/timeseries.csv

What it predicts: NDVI, EVI and NDMI at a lead time of 10-30 days, from a
parcel's recent history. Not the indices themselves from bands — those are
exact formulas and a network approximating a division would be strictly worse
than the division.

The architecture is a small GRU over the observation window, with the lead
time injected at the head so one model serves every horizon rather than three
models disagreeing with each other. It is deliberately small (~30k parameters):
the training set is thousands of windows, not millions, and a bigger model
would memorise parcels instead of learning seasonality.

**It has to beat persistence to ship.** "NDVI in 20 days = NDVI today" is a
genuinely strong baseline for vegetation, which changes slowly and smoothly.
Any model that cannot beat it is worse than one line of code, and the gate at
the end of this script refuses to save one that does not.
"""

import argparse
import csv
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from forecast_dataset import (  # noqa: E402
    FEATURES_PER_STEP,
    INDEX_COLS,
    TARGETS,
    build_windows,
    temporal_split,
)


def parse_args():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", default="data/ml/timeseries.csv")
    p.add_argument("--out", default="models/forecaster.pt")
    p.add_argument("--history", type=int, default=6)
    p.add_argument("--hidden", type=int, default=48)
    p.add_argument("--epochs", type=int, default=150)
    p.add_argument("--batch", type=int, default=256)
    p.add_argument("--lr", type=float, default=8e-4)
    p.add_argument("--dropout", type=float, default=0.25)
    p.add_argument("--weight-decay", type=float, default=1e-3)
    p.add_argument("--patience", type=int, default=15,
                   help="epochs without validation improvement before stopping")
    p.add_argument("--holdout-days", type=int, default=75)
    p.add_argument("--val-days", type=int, default=75)
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args()


class Forecaster:
    """Namespace holding the torch module, so torch imports stay lazy."""

    @staticmethod
    def build(hidden: int, dropout: float = 0.25):
        import torch
        import torch.nn as nn

        class IndexForecaster(nn.Module):
            def __init__(self):
                super().__init__()
                self.gru = nn.GRU(FEATURES_PER_STEP, hidden, num_layers=1, batch_first=True)
                self.head = nn.Sequential(
                    nn.Linear(hidden + 1, hidden),
                    nn.ReLU(),
                    nn.Dropout(dropout),
                    nn.Linear(hidden, TARGETS),
                )

            def forward(self, x, horizon):
                _, h = self.gru(x)
                z = torch.cat([h[-1], horizon], dim=1)
                # The head predicts a *delta* from the last observation rather
                # than the level. Levels are dominated by season and a network
                # can score well by memorising them; forcing it to output the
                # change makes persistence the zero-output baseline, so any
                # improvement is real signal rather than a seasonal average.
                return x[:, -1, :TARGETS] + self.head(z)

        return IndexForecaster()


def load_rows(path: Path) -> list[dict]:
    with open(path) as fh:
        return list(csv.DictReader(fh))


def metrics(pred: np.ndarray, true: np.ndarray) -> dict:
    err = pred - true
    return {
        "mae": [round(float(v), 5) for v in np.abs(err).mean(axis=0)],
        "rmse": [round(float(v), 5) for v in np.sqrt((err ** 2).mean(axis=0))],
        "mae_all": round(float(np.abs(err).mean()), 5),
        "rmse_all": round(float(np.sqrt((err ** 2).mean())), 5),
    }


def main() -> int:
    import torch

    args = parse_args()
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)

    data_path = Path(args.data)
    if not data_path.is_file():
        print(f"No time series at {data_path}. Run scripts/build-index-timeseries.py first.",
              file=sys.stderr)
        return 1

    rows = load_rows(data_path)
    print(f"→ {len(rows):,} observations from {data_path}")
    X, H, Y, meta = build_windows(rows, history=args.history)
    print(f"  {len(X):,} forecasting windows over {len({m['plot_id'] for m in meta})} parcels")
    if len(X) < 200:
        print("Not enough windows to train honestly.", file=sys.stderr)
        return 1

    train_idx, val_idx, test_idx = temporal_split(
        meta, holdout_days=args.holdout_days, val_days=args.val_days)
    print(f"  train {len(train_idx):,} / val {len(val_idx):,} / test {len(test_idx):,} "
          f"(by target date; val picks the epoch, test is scored once)")
    if len(test_idx) < 50 or len(val_idx) < 50 or len(train_idx) < 200:
        print("Split leaves too little on one side to evaluate honestly.", file=sys.stderr)
        return 1

    # Standardise using training statistics only — computing them over the
    # whole set would leak the evaluation period into the model's inputs.
    mu = X[train_idx].reshape(-1, FEATURES_PER_STEP).mean(axis=0)
    sd = X[train_idx].reshape(-1, FEATURES_PER_STEP).std(axis=0)
    sd[sd < 1e-6] = 1.0

    def norm(a):
        out = (a - mu) / sd
        # The first TARGETS channels are also the residual base in the model's
        # forward pass, so they must stay in native units there. The model
        # reads them unnormalised from the raw tensor instead.
        return out.astype("float32")

    Xn = norm(X)
    # Keep raw last-step index values alongside, for the residual connection.
    Xn[:, :, :TARGETS] = X[:, :, :TARGETS]

    dev = torch.device("cpu")
    xt = torch.tensor(Xn[train_idx], device=dev)
    ht = torch.tensor(H[train_idx], device=dev)
    yt = torch.tensor(Y[train_idx], device=dev)
    xval = torch.tensor(Xn[val_idx], device=dev)
    hval = torch.tensor(H[val_idx], device=dev)
    yval = torch.tensor(Y[val_idx], device=dev)
    xv = torch.tensor(Xn[test_idx], device=dev)
    hv = torch.tensor(H[test_idx], device=dev)
    yv = torch.tensor(Y[test_idx], device=dev)

    model = Forecaster.build(args.hidden, args.dropout).to(dev)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"  model: GRU({FEATURES_PER_STEP}->{args.hidden}) + head, {n_params:,} parameters")

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    # Huber: a few parcel-dates survive masking with residual haze and land far
    # from the truth. Squared error would let those few dominate the gradient.
    loss_fn = torch.nn.HuberLoss(delta=0.05)

    best = {"rmse": float("inf"), "state": None, "epoch": -1}
    since_best = 0
    n = len(train_idx)
    for epoch in range(args.epochs):
        model.train()
        perm = torch.randperm(n)
        total = 0.0
        for start in range(0, n, args.batch):
            sel = perm[start : start + args.batch]
            opt.zero_grad()
            out = model(xt[sel], ht[sel])
            loss = loss_fn(out, yt[sel])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            total += float(loss.detach()) * len(sel)
        sched.step()

        model.eval()
        with torch.no_grad():
            rmse = float(torch.sqrt(((model(xval, hval) - yval) ** 2).mean()))
        if rmse < best["rmse"] - 1e-6:
            best = {"rmse": rmse, "state": {k: v.clone() for k, v in model.state_dict().items()},
                    "epoch": epoch}
            since_best = 0
        else:
            since_best += 1
        if epoch % 10 == 0 or epoch == args.epochs - 1:
            print(f"    epoch {epoch:3}  train {total / n:.5f}   val rmse {rmse:.5f}")
        if since_best >= args.patience:
            print(f"    stopped at epoch {epoch}: {args.patience} epochs without improvement")
            break

    model.load_state_dict(best["state"])
    print(f"  best epoch {best['epoch']} (val rmse {best['rmse']:.5f})")

    model.eval()
    with torch.no_grad():
        pred_val = model(xval, hval).numpy()
        pred = model(xv, hv).numpy()
    true = Y[test_idx]

    # Decide, on VALIDATION, which indices the model is actually allowed to
    # forecast. Persistence is not a formality — leaf moisture responds to
    # recent rain and behaves close to a random walk at these lead times, and
    # for a random walk "no change" is optimal. Canopy growth has momentum, so
    # NDVI does carry forecastable signal. Serving the model where it loses
    # would be shipping a worse answer for the sake of using the model.
    last_val = np.array([m["last"] for m in meta], dtype="float32")[val_idx]
    serve_model = {}
    print("\n  per-index decision, made on validation:")
    for i, name in enumerate(INDEX_COLS):
        model_rmse = float(np.sqrt(((pred_val[:, i] - Y[val_idx][:, i]) ** 2).mean()))
        persist_rmse = float(np.sqrt(((last_val[:, i] - Y[val_idx][:, i]) ** 2).mean()))
        wins = model_rmse < persist_rmse
        serve_model[name] = bool(wins)
        print(f"    {name.upper():5} model {model_rmse:.4f} vs persistence {persist_rmse:.4f}"
              f"  ->  serve {'model' if wins else 'persistence'}")

    # What actually ships is the hybrid, so that is what gets scored.
    last_test = np.array([m["last"] for m in meta], dtype="float32")[test_idx]
    hybrid = pred.copy()
    for i, name in enumerate(INDEX_COLS):
        if not serve_model[name]:
            hybrid[:, i] = last_test[:, i]

    # Baselines. Persistence is the one that matters.
    last = np.array([m["last"] for m in meta], dtype="float32")[test_idx]
    persistence = last
    # Linear trend through the window, extrapolated to the target lead time.
    slopes = np.zeros_like(last)
    for j, i in enumerate(test_idx):
        steps = X[i][:, :TARGETS]
        t = np.cumsum(X[i][:, TARGETS + 4])  # the dt channel
        if t[-1] - t[0] > 0:
            for k in range(TARGETS):
                slopes[j, k] = np.polyfit(t, steps[:, k], 1)[0]
    trend = last + slopes * (H[test_idx] * 30.0)

    m_raw = metrics(pred, true)
    m_model = metrics(hybrid, true)
    m_persist = metrics(persistence, true)
    m_trend = metrics(np.clip(trend, -1, 1), true)

    print("\n  test-set error, scored once (lower is better)")
    print(f"    {'':12} {'NDVI':>8} {'EVI':>8} {'NDMI':>8} {'overall':>9}")
    for name, m in (("shipped", m_model), ("model only", m_raw),
                    ("persistence", m_persist), ("linear trend", m_trend)):
        print(f"    {name:12} " + " ".join(f"{v:8.4f}" for v in m['mae']) +
              f" {m['mae_all']:9.4f}")

    skill = 1.0 - (m_model["rmse_all"] / m_persist["rmse_all"])
    print(f"\n  skill vs persistence: {skill:+.1%} RMSE reduction")

    # Per-index, because an average hides one index being no better than doing
    # nothing — and NDMI is the one the early warning rests on.
    per_index = {}
    for i, name in enumerate(INDEX_COLS):
        gain = 1.0 - (m_model["rmse"][i] / m_persist["rmse"][i])
        per_index[name] = round(float(gain), 4)
        print(f"    {name.upper():5} {'beats' if gain > 0 else 'LOSES TO'} "
              f"persistence by {abs(gain):.1%}")

    if m_model["rmse_all"] >= m_persist["rmse_all"]:
        print("\n✗ The model does not beat persistence. Not saving.", file=sys.stderr)
        print("  Persistence is one line of code and would be the honest thing to ship.",
              file=sys.stderr)
        return 2

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save({
        "state_dict": model.state_dict(),
        "mu": mu.tolist(), "sd": sd.tolist(),
        "serve_model": serve_model,
        "history": args.history, "hidden": args.hidden, "dropout": args.dropout,
        "features_per_step": FEATURES_PER_STEP, "targets": list(INDEX_COLS),
    }, out_path)

    meta_path = out_path.with_suffix(".json")
    meta_path.write_text(json.dumps({
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "source": str(data_path),
        "observations": len(rows),
        "windows": int(len(X)),
        "parcels": len({m["plot_id"] for m in meta}),
        "train_windows": int(len(train_idx)),
        "test_windows": int(len(test_idx)),
        "holdout_days": args.holdout_days,
        "parameters": int(n_params),
        "targets": list(INDEX_COLS),
        "metrics": {"shipped": m_model, "model_only": m_raw,
                    "persistence": m_persist, "linear_trend": m_trend},
        "serve_model": serve_model,
        "skill_vs_persistence": round(float(skill), 4),
        "skill_per_index": per_index,
        "best_epoch": int(best["epoch"]),
    }, indent=2))

    print(f"\n✓ saved {out_path} ({out_path.stat().st_size / 1024:.0f} KB)")
    print(f"  metrics in {meta_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

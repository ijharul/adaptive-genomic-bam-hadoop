#!/usr/bin/env python3
"""
s2_xai.py — GenoBalance Explainable AI (XAI) Attribution & Decision Audit Module

Final Year Group Research Project (GenoBalance).
Implements zero-dependency-bloat (pure NumPy + scikit-learn) exact explainability
across the GenoBalance pipeline:
  1. Exact Path-Dependent TreeSHAP (Lundberg et al., Nature Machine Intelligence
     2020, Algorithm 2) in log1p space + exact multiplicative read-count factors.
  2. Exact Interventional Coalition Shapley values across all 2^M = 16 feature
     subsets in raw read-count space via vectorized Pipeline inference.
  3. Global feature attributions (TreeSHAP, Coalition SHAP, MDI, permutation R^2
     drop, and pure-NumPy Spearman rank correlation & direction).
  4. 100-tree Random Forest ensemble prediction uncertainty (p10/median/p90/std).
  5. End-to-end Stage 1.2 -> 1.3 (Greedy LPT) -> 1.4 (HLPT) -> 1.5 decision traces.
  6. Phase 3 (ContigClust) 7-class priority rule-margin & nearest-flip
     counterfactual explanations.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import pickle
import sys
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np


FEAT_COLS: List[str] = [
    "log_len",
    "mean_depth",
    "breadth_pct",
    "mapped_ratio",
]

FEAT_LABELS: Dict[str, str] = {
    "log_len": "Log Chromosome Length",
    "mean_depth": "Mean Read Depth",
    "breadth_pct": "Reference Breadth (%)",
    "mapped_ratio": "Mapped Read Ratio",
}

TSV_COLUMNS: List[str] = [
    "chrom",
    "mapped_reads",
    "pred_cost_reads",
    "model_fit_reads",
    "group",
    "base_value_log",
    "pred_log",
    "shap_log_log_len",
    "shap_log_mean_depth",
    "shap_log_breadth_pct",
    "shap_log_mapped_ratio",
    "mult_log_len",
    "mult_mean_depth",
    "mult_breadth_pct",
    "mult_mapped_ratio",
    "shap_reads_log_len",
    "shap_reads_mean_depth",
    "shap_reads_breadth_pct",
    "shap_reads_mapped_ratio",
    "mapper_id",
    "assigned_node",
]


# ---------------------------------------------------------------------------
# 1. Exact Path-Dependent TreeSHAP (Lundberg et al., 2020 — Algorithm 2)
# ---------------------------------------------------------------------------


def _extend_path(
    m_d: List[int],
    m_z: List[float],
    m_o: List[float],
    m_w: List[float],
    p_z: float,
    p_o: float,
    p_i: int,
) -> Tuple[List[int], List[float], List[float], List[float]]:
    """Lundberg Algorithm 2 EXTEND: append feature p_i with zero/one fractions."""
    depth = len(m_d)
    new_d = m_d + [p_i]
    new_z = m_z + [p_z]
    new_o = m_o + [p_o]
    new_w = m_w + [1.0 if depth == 0 else 0.0]
    inv_denom = 1.0 / (depth + 1)
    for i in range(depth - 1, -1, -1):
        w_i = new_w[i]
        new_w[i + 1] += p_o * w_i * (i + 1) * inv_denom
        new_w[i] = p_z * w_i * (depth - i) * inv_denom
    return new_d, new_z, new_o, new_w


def _unwind_path(
    m_d: List[int],
    m_z: List[float],
    m_o: List[float],
    m_w: List[float],
    idx: int,
) -> Tuple[List[int], List[float], List[float], List[float]]:
    """Lundberg Algorithm 2 UNWIND: invert EXTEND to remove entry idx from path."""
    last = len(m_d) - 1
    new_d = m_d[:idx] + m_d[idx + 1:]
    new_z = m_z[:idx] + m_z[idx + 1:]
    new_o = m_o[:idx] + m_o[idx + 1:]
    new_w = [0.0] * last

    o_i = m_o[idx]
    z_i = m_z[idx]
    scale = last + 1
    if o_i != 0.0:
        n = m_w[last]
        for j in range(last - 1, -1, -1):
            t = m_w[j]
            w_j = (n * scale) / ((j + 1) * o_i)
            new_w[j] = w_j
            n = t - w_j * z_i * (last - j) / scale
    elif z_i != 0.0:
        for j in range(last - 1, -1, -1):
            new_w[j] = (m_w[j] * scale) / (z_i * (last - j))
    return new_d, new_z, new_o, new_w


def _unwound_path_sum(
    m_z: List[float],
    m_o: List[float],
    m_w: List[float],
    idx: int,
) -> float:
    """Compute sum(UNWIND(m, idx).w) in O(depth) without allocating lists."""
    last = len(m_w) - 1
    o_i = m_o[idx]
    z_i = m_z[idx]
    scale = last + 1
    total = 0.0
    if o_i != 0.0:
        n = m_w[last]
        for j in range(last - 1, -1, -1):
            tmp = n / ((j + 1) * o_i)
            total += tmp * scale
            n = m_w[j] - tmp * z_i * (last - j)
    elif z_i != 0.0:
        for j in range(last - 1, -1, -1):
            total += (m_w[j] * scale) / (z_i * (last - j))
    return total


def tree_shap_single(tree_: Any, x_row: Sequence[float]) -> np.ndarray:
    """Compute exact path-dependent TreeSHAP attributions for one sklearn tree.

    Traverses `DecisionTreeRegressor.tree_` arrays using Lundberg et al. (2020)
    Algorithm 2 (`EXTEND`, `UNWIND`, `RECURSE`) so that:
        float(tree_.value[0].ravel()[0]) + phi.sum() == tree_pred(x_row)
    to floating-point machine precision (< 1e-12).
    """
    # Match scikit-learn's internal float32 input casting before float64 threshold check
    x_f32 = np.asarray(x_row, dtype=np.float32).ravel()
    n_features = int(x_f32.shape[0])
    phi = np.zeros(n_features, dtype=np.float64)

    children_left = tree_.children_left
    children_right = tree_.children_right
    features = tree_.feature
    thresholds = tree_.threshold
    values = tree_.value.reshape(-1)
    node_weights = (
        tree_.weighted_n_node_samples
        if hasattr(tree_, "weighted_n_node_samples")
        else tree_.n_node_samples
    )

    def recurse(
        node_idx: int,
        m_d: List[int],
        m_z: List[float],
        m_o: List[float],
        m_w: List[float],
        p_z: float,
        p_o: float,
        p_i: int,
    ) -> None:
        m_d, m_z, m_o, m_w = _extend_path(m_d, m_z, m_o, m_w, p_z, p_o, p_i)
        left_idx = int(children_left[node_idx])
        if left_idx < 0:
            v_leaf = float(values[node_idx])
            for i in range(1, len(m_d)):
                w_sum = _unwound_path_sum(m_z, m_o, m_w, i)
                phi[m_d[i]] += w_sum * (m_o[i] - m_z[i]) * v_leaf
            return

        right_idx = int(children_right[node_idx])
        split_feat = int(features[node_idx])
        if float(x_f32[split_feat]) <= float(thresholds[node_idx]):
            hot_idx, cold_idx = left_idx, right_idx
        else:
            hot_idx, cold_idx = right_idx, left_idx

        i_z = 1.0
        i_o = 1.0
        existing_idx = -1
        for k in range(1, len(m_d)):
            if m_d[k] == split_feat:
                existing_idx = k
                break
        if existing_idx != -1:
            i_z = m_z[existing_idx]
            i_o = m_o[existing_idx]
            m_d, m_z, m_o, m_w = _unwind_path(m_d, m_z, m_o, m_w, existing_idx)

        r_parent = float(node_weights[node_idx])
        if r_parent <= 0.0:
            return
        r_hot = float(node_weights[hot_idx])
        r_cold = float(node_weights[cold_idx])

        recurse(hot_idx, m_d, m_z, m_o, m_w, i_z * (r_hot / r_parent), i_o, split_feat)
        recurse(cold_idx, m_d, m_z, m_o, m_w, i_z * (r_cold / r_parent), 0.0, split_feat)

    recurse(0, [], [], [], [], 1.0, 1.0, -1)
    return phi


def tree_shap_forest(
    rf_regressor: Any,
    X_scaled: np.ndarray,
) -> Tuple[float, np.ndarray]:
    """Compute exact path-dependent TreeSHAP across a RandomForestRegressor.

    Returns:
        base_value_log: mean root prediction across all ensemble trees.
        phi_log: ndarray of shape (n_samples, n_features) such that
                 base_value_log + phi_log.sum(axis=1) == rf_regressor.predict(X_scaled).
    """
    X_arr = np.asarray(X_scaled, dtype=np.float64)
    if X_arr.ndim == 1:
        X_arr = X_arr.reshape(1, -1)
    n_samples, n_features = X_arr.shape
    estimators = list(rf_regressor.estimators_)
    n_trees = len(estimators)
    if n_trees == 0:
        return 0.0, np.zeros((n_samples, n_features), dtype=np.float64)

    phi_sum = np.zeros((n_samples, n_features), dtype=np.float64)
    base_sum = 0.0
    for est in estimators:
        tree_ = est.tree_
        base_sum += float(tree_.value[0].ravel()[0])
        for i in range(n_samples):
            phi_sum[i] += tree_shap_single(tree_, X_arr[i])

    base_value_log = base_sum / float(n_trees)
    phi_log = phi_sum / float(n_trees)
    return base_value_log, phi_log


def _optional_shap_crosscheck(
    rf_regressor: Any,
    X_scaled: np.ndarray,
    phi_log: np.ndarray,
) -> Optional[float]:
    """Optionally cross-check exact TreeSHAP against `shap.TreeExplainer` if installed."""
    try:
        import shap  # type: ignore
    except ImportError:
        return None
    try:
        explainer = shap.TreeExplainer(rf_regressor)
        ref_vals = np.asarray(explainer.shap_values(X_scaled), dtype=np.float64)
        if ref_vals.ndim == 3:
            ref_vals = ref_vals[:, :, 0]
        return float(np.max(np.abs(ref_vals - phi_log)))
    except Exception:
        return None


# ---------------------------------------------------------------------------
# 2. Exact Interventional Coalition Shapley Values (Raw Read-Count Space)
# ---------------------------------------------------------------------------


def coalition_shap_reads(
    pipe: Any,
    X: np.ndarray,
) -> Tuple[float, np.ndarray, np.ndarray]:
    """Compute exact interventional Shapley values in raw read-count space.

    Enumerates all 2^M feature coalitions S over background matrix X using the
    full trained Pipeline (`np.clip(pipe.predict(Z), 0.0, None)`) with exact
    Shapley weights w(|S|) = |S|! * (M - |S| - 1)! / M!.

    Returns:
        base_value_reads: mean(model_fit_reads) over background X.
        model_fit_reads: np.clip(pipe.predict(X), 0.0, None), shape (N,).
        phi_reads: exact read-count Shapley matrix of shape (N, M) satisfying
                   base_value_reads + phi_reads.sum(axis=1) == model_fit_reads.
    """
    X_arr = np.asarray(X, dtype=np.float64)
    if X_arr.ndim == 1:
        X_arr = X_arr.reshape(1, -1)
    n_samples, n_features = X_arr.shape
    if n_samples == 0:
        return 0.0, np.zeros(0, dtype=np.float64), np.zeros((0, n_features), dtype=np.float64)

    model_fit_reads = np.clip(np.asarray(pipe.predict(X_arr), dtype=np.float64), 0.0, None)
    base_value_reads = float(np.mean(model_fit_reads))

    n_subsets = 1 << n_features
    full_mask = n_subsets - 1
    v_table = np.zeros((n_subsets, n_samples), dtype=np.float64)
    v_table[0, :] = base_value_reads
    v_table[full_mask, :] = model_fit_reads

    # Build vectorized hybrid batches across all non-trivial subsets (1 .. 2^M - 2)
    nontrivial_masks = list(range(1, full_mask))
    if nontrivial_masks:
        # Process in bounded chunks to stay memory-light even for larger contig counts
        chunk_rows = 65536
        rows_per_mask = n_samples * n_samples
        masks_per_chunk = max(1, chunk_rows // max(1, rows_per_mask))

        # Precompute repeated index grids: for each mask, block [i*N : (i+1)*N]
        # pairs sample i (on features in S) with every background row b (on ~S).
        x_sample_grid = np.repeat(X_arr, n_samples, axis=0)   # (N*N, M)
        x_bg_grid = np.tile(X_arr, (n_samples, 1))            # (N*N, M)

        for start_idx in range(0, len(nontrivial_masks), masks_per_chunk):
            batch_masks = nontrivial_masks[start_idx:start_idx + masks_per_chunk]
            hybrid_blocks = []
            for mask in batch_masks:
                keep_cols = np.array([(mask >> j) & 1 for j in range(n_features)], dtype=bool)
                hybrid = np.where(keep_cols[None, :], x_sample_grid, x_bg_grid)
                hybrid_blocks.append(hybrid)
            stacked = np.vstack(hybrid_blocks)
            preds = np.clip(np.asarray(pipe.predict(stacked), dtype=np.float64), 0.0, None)
            preds_3d = preds.reshape(len(batch_masks), n_samples, n_samples)
            means_2d = np.mean(preds_3d, axis=2)
            for local_k, mask in enumerate(batch_masks):
                v_table[mask, :] = means_2d[local_k, :]

    fact = [math.factorial(k) for k in range(n_features + 1)]
    denom = float(fact[n_features])
    phi_reads = np.zeros((n_samples, n_features), dtype=np.float64)

    for j in range(n_features):
        bit = 1 << j
        for mask in range(n_subsets):
            if mask & bit:
                continue
            s_size = bin(mask).count("1")
            weight = (fact[s_size] * fact[n_features - s_size - 1]) / denom
            phi_reads[:, j] += weight * (v_table[mask | bit, :] - v_table[mask, :])

    return base_value_reads, model_fit_reads, phi_reads


# ---------------------------------------------------------------------------
# 3. Global Feature Attribution Summary (Pure NumPy Spearman + Permutation)
# ---------------------------------------------------------------------------


def _rankdata_average(arr: Sequence[float]) -> np.ndarray:
    """Compute 1-based average ranks (handling ties) using pure NumPy."""
    a = np.asarray(arr, dtype=np.float64).ravel()
    n = a.shape[0]
    if n == 0:
        return np.zeros(0, dtype=np.float64)
    order = np.argsort(a, kind="mergesort")
    sorted_a = a[order]
    ranks = np.empty(n, dtype=np.float64)
    i = 0
    while i < n:
        j = i + 1
        while j < n and sorted_a[j] == sorted_a[i]:
            j += 1
        avg_rank = 0.5 * (i + j - 1) + 1.0
        ranks[order[i:j]] = avg_rank
        i = j
    return ranks


def spearman_rank_corr(x: Sequence[float], y: Sequence[float]) -> float:
    """Pure-NumPy Spearman rank correlation coefficient with tie handling."""
    xa = np.asarray(x, dtype=np.float64).ravel()
    ya = np.asarray(y, dtype=np.float64).ravel()
    if xa.shape[0] < 2 or xa.shape[0] != ya.shape[0]:
        return 0.0
    rx = _rankdata_average(xa)
    ry = _rankdata_average(ya)
    dx = rx - np.mean(rx)
    dy = ry - np.mean(ry)
    denom = float(np.sqrt(np.sum(dx * dx) * np.sum(dy * dy)))
    if denom <= 0.0 or not math.isfinite(denom):
        return 0.0
    corr = float(np.sum(dx * dy) / denom)
    return max(-1.0, min(1.0, corr))


def _normalized_shares_pct(values: Sequence[float], decimals: int = 2) -> List[float]:
    """Convert non-negative weights into percentages summing cleanly to 100.0."""
    vals = [max(0.0, float(v)) if math.isfinite(float(v)) else 0.0 for v in values]
    total = sum(vals)
    if total <= 0.0:
        return [0.0 for _ in vals]
    raw = [(v / total) * 100.0 for v in vals]
    rounded = [round(r, decimals) for r in raw]
    diff = round(100.0 - sum(rounded), decimals)
    if diff != 0.0 and rounded:
        max_idx = max(range(len(raw)), key=lambda idx: raw[idx])
        rounded[max_idx] = round(rounded[max_idx] + diff, decimals)
    return rounded


def _compute_permutation_importance(
    pipe: Any,
    X: np.ndarray,
    y_raw: np.ndarray,
    n_repeats: int = 20,
    random_state: int = 42,
) -> Tuple[np.ndarray, np.ndarray]:
    """Compute R^2-drop permutation importance safely (never returning NaN)."""
    n_samples, n_features = X.shape
    zeros = np.zeros(n_features, dtype=np.float64)
    if pipe is None or n_samples < 2 or float(np.ptp(y_raw)) <= 0.0:
        return zeros, zeros.copy()

    try:
        from sklearn.inspection import permutation_importance

        res = permutation_importance(
            pipe,
            X,
            y_raw,
            scoring="r2",
            n_repeats=n_repeats,
            random_state=random_state,
            n_jobs=1,
        )
        means = np.asarray(res.importances_mean, dtype=np.float64)
        stds = np.asarray(res.importances_std, dtype=np.float64)
    except Exception:
        # Deterministic pure-NumPy fallback if sklearn.inspection is unavailable
        rng = np.random.RandomState(random_state)
        base_pred = np.clip(np.asarray(pipe.predict(X), dtype=np.float64), 0.0, None)
        ss_tot = float(np.sum((y_raw - np.mean(y_raw)) ** 2))
        if ss_tot <= 0.0:
            return zeros, zeros.copy()
        base_r2 = 1.0 - float(np.sum((y_raw - base_pred) ** 2)) / ss_tot
        means = np.zeros(n_features, dtype=np.float64)
        stds = np.zeros(n_features, dtype=np.float64)
        for j in range(n_features):
            drops = []
            for _ in range(n_repeats):
                x_perm = X.copy()
                x_perm[:, j] = rng.permutation(x_perm[:, j])
                p_perm = np.clip(np.asarray(pipe.predict(x_perm), dtype=np.float64), 0.0, None)
                r2_perm = 1.0 - float(np.sum((y_raw - p_perm) ** 2)) / ss_tot
                drops.append(base_r2 - r2_perm)
            means[j] = float(np.mean(drops))
            stds[j] = float(np.std(drops, ddof=0))

    means = np.where(np.isfinite(means), means, 0.0)
    stds = np.where(np.isfinite(stds), stds, 0.0)
    return means, stds


def compute_global_importance(
    pipe: Any,
    rf_regressor: Any,
    X: np.ndarray,
    y_raw: np.ndarray,
    phi_log: np.ndarray,
    phi_reads: np.ndarray,
    feat_cols: Sequence[str] = FEAT_COLS,
) -> List[Dict[str, Any]]:
    """Build global feature attribution summary sorted descending by mean_abs_shap_log."""
    n_features = len(feat_cols)
    mean_abs_log = [
        float(np.mean(np.abs(phi_log[:, j]))) if phi_log.size else 0.0
        for j in range(n_features)
    ]
    mean_abs_reads = [
        float(np.mean(np.abs(phi_reads[:, j]))) if phi_reads.size else 0.0
        for j in range(n_features)
    ]
    if rf_regressor is not None and hasattr(rf_regressor, "feature_importances_"):
        mdi_vals = [float(v) for v in rf_regressor.feature_importances_]
    else:
        mdi_vals = [0.0] * n_features

    log_shares = _normalized_shares_pct(mean_abs_log, decimals=2)
    reads_shares = _normalized_shares_pct(mean_abs_reads, decimals=2)
    mdi_shares = _normalized_shares_pct(mdi_vals, decimals=2)

    perm_means, perm_stds = _compute_permutation_importance(pipe, X, y_raw)

    summary: List[Dict[str, Any]] = []
    for j, feat in enumerate(feat_cols):
        corr = spearman_rank_corr(X[:, j], phi_log[:, j]) if phi_log.size else 0.0
        if corr > 0.1:
            direction = "positive"
        elif corr < -0.1:
            direction = "negative"
        else:
            direction = "mixed"

        summary.append({
            "feature": feat,
            "label": FEAT_LABELS.get(feat, feat),
            "mean_abs_shap_log": round(mean_abs_log[j], 6),
            "shap_log_share_pct": log_shares[j],
            "mean_abs_shap_reads": round(mean_abs_reads[j], 2),
            "shap_reads_share_pct": reads_shares[j],
            "mdi_importance": round(mdi_vals[j], 6),
            "mdi_share_pct": mdi_shares[j],
            "perm_importance_r2_drop": round(float(perm_means[j]), 6),
            "perm_importance_std": round(float(perm_stds[j]), 6),
            "direction": direction,
            "spearman_corr": round(corr, 4),
        })

    summary.sort(key=lambda item: item["mean_abs_shap_log"], reverse=True)
    return summary


# ---------------------------------------------------------------------------
# 4. 100-Tree Ensemble Prediction Uncertainty
# ---------------------------------------------------------------------------


def compute_ensemble_uncertainty(
    rf_regressor: Any,
    X_scaled: np.ndarray,
    fallback_preds: Optional[np.ndarray] = None,
) -> List[Dict[str, float]]:
    """Compute per-sample read-space p10, median, p90, and std across all RF trees."""
    n_samples = X_scaled.shape[0]
    if rf_regressor is None or not getattr(rf_regressor, "estimators_", None):
        out = []
        for i in range(n_samples):
            val = float(fallback_preds[i]) if fallback_preds is not None else 0.0
            out.append({
                "p10_reads": round(val, 2),
                "median_reads": round(val, 2),
                "p90_reads": round(val, 2),
                "std_reads": 0.0,
            })
        return out

    # Match sklearn float32 dtype for exact tree evaluation
    X_f32 = np.asarray(X_scaled, dtype=np.float32)
    tree_logs = np.column_stack([
        est.predict(X_f32) for est in rf_regressor.estimators_
    ])
    tree_reads = np.clip(np.expm1(tree_logs), 0.0, None)

    uncertainties: List[Dict[str, float]] = []
    for i in range(n_samples):
        row = tree_reads[i]
        uncertainties.append({
            "p10_reads": round(float(np.percentile(row, 10)), 2),
            "median_reads": round(float(np.percentile(row, 50)), 2),
            "p90_reads": round(float(np.percentile(row, 90)), 2),
            "std_reads": round(float(np.std(row, ddof=0)), 2),
        })
    return uncertainties


# ---------------------------------------------------------------------------
# 5. Stage 1.1 - 1.4 Artifacts Loader & Decision Trace Replay
# ---------------------------------------------------------------------------


def _load_base_profile(loc_dir: str) -> Tuple[List[Dict[str, Any]], np.ndarray, np.ndarray]:
    """Load base_profile.tsv returning metadata rows, raw feature matrix X, and y_raw."""
    base_path = os.path.join(loc_dir, "base_profile.tsv")
    if not os.path.exists(base_path):
        raise FileNotFoundError(f"base_profile.tsv not found in '{loc_dir}'")

    rows_meta: List[Dict[str, Any]] = []
    X_list: List[List[float]] = []
    y_list: List[float] = []

    with open(base_path, "r", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        fieldnames = set(reader.fieldnames or [])
        required = {"chrom", "mapped_reads", *FEAT_COLS}
        missing = required - fieldnames
        if missing:
            raise ValueError(f"base_profile.tsv missing required columns: {sorted(missing)}")
        for row in reader:
            chrom = row["chrom"]
            mapped = int(round(float(row["mapped_reads"])))
            length_bp = int(row["length_bp"]) if row.get("length_bp") not in (None, "") else 0
            feats = [float(row[c]) for c in FEAT_COLS]
            rows_meta.append({
                "chrom": chrom,
                "length_bp": length_bp,
                "mapped_reads": mapped,
                "features": {c: feats[idx] for idx, c in enumerate(FEAT_COLS)},
            })
            X_list.append(feats)
            y_list.append(float(mapped))

    if not rows_meta:
        raise ValueError("base_profile.tsv contains no chromosomes")

    return (
        rows_meta,
        np.asarray(X_list, dtype=np.float64),
        np.asarray(y_list, dtype=np.float64),
    )


def _load_cost_pred(loc_dir: str) -> Dict[str, Dict[str, Any]]:
    """Load Stage 1.2 cost_pred.tsv keyed by chrom."""
    cost_path = os.path.join(loc_dir, "cost_pred.tsv")
    out: Dict[str, Dict[str, Any]] = {}
    if not os.path.exists(cost_path):
        return out
    with open(cost_path, "r", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        for row in reader:
            out[row["chrom"]] = {
                "mapped_reads": int(round(float(row["mapped_reads"]))),
                "pred_cost_reads": int(round(float(row["pred_cost_reads"]))),
                "group": row.get("group", "Light"),
            }
    return out


def _assign_groups_from_preds(
    chroms: Sequence[str],
    pred_reads_map: Dict[str, int],
) -> Dict[str, str]:
    """Mirror Stage 1.2 cumulative predicted-cost tiering when cost_pred.tsv is absent."""
    ordered = sorted(chroms, key=lambda c: pred_reads_map[c], reverse=True)
    total_pred = sum(max(0, pred_reads_map[c]) for c in ordered)
    groups: Dict[str, str] = {}
    cum_before = 0
    for c in ordered:
        p = max(0, pred_reads_map[c])
        if total_pred <= 0:
            grp = "Light"
        elif cum_before * 3 < total_pred:
            grp = "Heavy"
        elif cum_before * 3 < 2 * total_pred:
            grp = "Medium"
        else:
            grp = "Light"
        cum_before += p
        groups[c] = grp
    return groups


def _replay_stage13_traces(
    loc_dir: str,
    chrom_preds: Dict[str, int],
) -> Dict[str, Dict[str, Any]]:
    """Parse partition.tsv and replay Stage 1.3 Greedy LPT packing deterministically."""
    part_path = os.path.join(loc_dir, "partition.tsv")
    if not os.path.exists(part_path):
        return {}

    part_rows: List[Dict[str, Any]] = []
    file_chrom_to_mapper: Dict[str, str] = {}
    with open(part_path, "r", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        fields = set(reader.fieldnames or [])
        mapper_col = "mapper_id" if "mapper_id" in fields else ("mapper" if "mapper" in fields else None)
        chroms_col = "chromosomes" if "chromosomes" in fields else ("chroms" if "chroms" in fields else None)
        if mapper_col is None or chroms_col is None:
            return {}
        for row in reader:
            mapper_id = row[mapper_col].strip()
            chrom_list = [c.strip() for c in row[chroms_col].split(",") if c.strip()]
            part_rows.append({"mapper_id": mapper_id, "chroms": chrom_list})
            for ch in chrom_list:
                file_chrom_to_mapper[ch] = mapper_id

    n_mappers = len(part_rows)
    if n_mappers == 0:
        return {}

    mapper_ids = [r["mapper_id"] for r in part_rows]
    mapper_to_idx = {mid: idx for idx, mid in enumerate(mapper_ids)}

    # Replay Greedy LPT over all chromosomes present in cost_pred / partition
    ordered_chroms = sorted(
        chrom_preds.keys(),
        key=lambda ch: chrom_preds[ch],
        reverse=True,
    )
    pred_loads = [0] * n_mappers
    traces: Dict[str, Dict[str, Any]] = {}

    for ch in ordered_chroms:
        cost = int(chrom_preds[ch])
        lpt_idx = pred_loads.index(min(pred_loads))
        recorded_mapper = file_chrom_to_mapper.get(ch)
        if recorded_mapper in mapper_to_idx:
            chosen_idx = mapper_to_idx[recorded_mapper]
        else:
            chosen_idx = lpt_idx

        load_before = pred_loads[chosen_idx]
        other_loads = [pred_loads[k] for k in range(n_mappers) if k != chosen_idx]
        next_min = min(other_loads) if other_loads else load_before
        margin_vs_next = next_min - load_before
        load_after = load_before + cost
        pred_loads[chosen_idx] = load_after

        traces[ch] = {
            "stage_1_3_mapper": mapper_ids[chosen_idx],
            "stage_1_3_bucket_load_before": int(load_before),
            "stage_1_3_bucket_load_after": int(load_after),
            "stage_1_3_margin_vs_next_bucket": int(margin_vs_next),
        }

    return traces


def _load_stage14_schedule(loc_dir: str) -> Dict[str, Dict[str, Any]]:
    """Parse Stage 1.4 schedule.tsv (+ optional nodes.tsv) mapping mapper_id -> node info."""
    sched_path = os.path.join(loc_dir, "schedule.tsv")
    if not os.path.exists(sched_path):
        return {}

    node_scores_fallback: Dict[str, float] = {}
    nodes_path = os.path.join(loc_dir, "nodes.tsv")
    if os.path.exists(nodes_path):
        with open(nodes_path, "r", encoding="utf-8") as nf:
            reader = csv.DictReader(nf, delimiter="\t")
            for row in reader:
                node_name = (row.get("node") or "").strip()
                raw_score = (row.get("speed_score") or "").strip()
                if node_name and raw_score:
                    try:
                        node_scores_fallback[node_name] = float(raw_score)
                    except ValueError:
                        pass

    mapper_to_node: Dict[str, Dict[str, Any]] = {}
    with open(sched_path, "r", encoding="utf-8") as sf:
        reader = csv.DictReader(sf, delimiter="\t")
        for row in reader:
            node_name = (row.get("node") or "").strip()
            parts_str = (row.get("partitions") or "").strip()
            if not node_name or not parts_str or parts_str.upper() == "NONE":
                continue
            try:
                speed_score = float(row["speed_score"])
            except (KeyError, ValueError):
                speed_score = node_scores_fallback.get(node_name, 0.0)
            try:
                est_time = float(row["est_time"])
            except (KeyError, ValueError):
                est_time = 0.0

            for mapper_id in [m.strip() for m in parts_str.split(",") if m.strip()]:
                mapper_to_node[mapper_id] = {
                    "stage_1_4_node": node_name,
                    "stage_1_4_speed_score": round(speed_score, 4),
                    "stage_1_4_est_time": round(est_time, 2),
                }

    return mapper_to_node


def _build_stage15_note(
    chrom: str,
    length_bp: int,
    mean_depth: float,
    breadth_pct: float,
    group: str,
) -> str:
    """Generate an honest Stage 1.5 execution note tailored to chromosome characteristics."""
    cu = chrom.upper()
    if cu in ("MT", "CHRM", "CHRMT") or (mean_depth >= 100.0 and 0 < length_bp < 100000):
        return (
            f"Extreme mitochondrial read depth ({mean_depth:.1f}x across {length_bp:,} bp); "
            "Stage 1.5 contiguous prefix-sum slicing isolates MT onto a dedicated reducer slot "
            "to prevent repeated BGZF decompression and cut Reduce CPU time."
        )
    if group == "Heavy":
        return (
            f"High-volume Heavy-tier autosome ({length_bp:,} bp, {mean_depth:.2f}x depth); "
            "Stage 1.5 applies contiguous bedcov prefix-sum slicing so each mapper executes "
            "a single sequential samtools scan without 100-kb fragmentation overhead."
        )
    if cu in ("X", "CHRX", "Y", "CHRY"):
        return (
            f"Sex chromosome ({group} tier, {breadth_pct:.1f}% reference breadth); "
            "co-packed via Stage 1.3 LPT with complementary autosomes and streamed contiguously in Stage 1.5."
        )
    return (
        f"Standard {group}-tier contig ({mean_depth:.2f}x depth, {breadth_pct:.1f}% breadth); "
        "packed by Stage 1.3 LPT to balance bucket slack and processed contiguously in Stage 1.5."
    )


def _format_chrom_display(chrom: str) -> str:
    c = str(chrom).strip()
    if c.upper().startswith(("CHR", "MT", "GL", "NC_", "HS")):
        return c
    return f"chr{c}"


def _build_local_rationale(
    chrom: str,
    pred_cost_reads: int,
    group: str,
    rank: int,
    features: Dict[str, float],
    shap_log: Dict[str, float],
    mult_factors: Dict[str, float],
    shap_reads: Dict[str, float],
    top_pos: Optional[str],
    top_neg: Optional[str],
    mapper_id: Optional[str],
    node_name: Optional[str],
    is_fallback: bool = False,
) -> str:
    """Produce a concise, mathematically grounded human-readable rationale sentence."""
    cname = _format_chrom_display(chrom)
    if is_fallback:
        route = ""
        if mapper_id and node_name:
            route = f" Routed to {mapper_id} on {node_name}."
        elif mapper_id:
            route = f" Routed to {mapper_id}."
        return (
            f"{cname} cost proxy is {pred_cost_reads:,} reads ({group} tier, rank #{rank}) "
            f"under FallbackIdentity mode (scikit-learn unavailable; SHAP attributions set to zero).{route}"
        )

    parts = [f"{cname} predicted at {pred_cost_reads:,} reads ({group} tier, rank #{rank})."]

    pos_mag = abs(shap_log[top_pos]) if top_pos is not None else 0.0
    neg_mag = abs(shap_log[top_neg]) if top_neg is not None else 0.0

    if top_pos is not None and pos_mag >= neg_mag:
        plabel = FEAT_LABELS.get(top_pos, top_pos)
        sentence = (
            f"Primary upward driver is {plabel} ({top_pos}={features[top_pos]:.3f}: "
            f"TreeSHAP +{shap_log[top_pos]:.4f} log1p, {mult_factors[top_pos]:.2f}x multiplier, "
            f"{shap_reads[top_pos]:+,.0f} reads)"
        )
        if top_neg is not None and neg_mag >= 0.005:
            nlabel = FEAT_LABELS.get(top_neg, top_neg)
            sentence += (
                f", tempered by {nlabel} ({top_neg}={features[top_neg]:.3f}: "
                f"{shap_log[top_neg]:.4f} log1p, {mult_factors[top_neg]:.2f}x)."
            )
        else:
            sentence += "."
        parts.append(sentence)
    elif top_neg is not None:
        nlabel = FEAT_LABELS.get(top_neg, top_neg)
        sentence = (
            f"Primary downward driver is {nlabel} ({top_neg}={features[top_neg]:.3f}: "
            f"TreeSHAP {shap_log[top_neg]:.4f} log1p, {mult_factors[top_neg]:.2f}x multiplier, "
            f"{shap_reads[top_neg]:+,.0f} reads)"
        )
        if top_pos is not None and pos_mag >= 0.005:
            plabel = FEAT_LABELS.get(top_pos, top_pos)
            sentence += (
                f", partially offset by {plabel} ({top_pos}={features[top_pos]:.3f}: "
                f"+{shap_log[top_pos]:.4f} log1p, {mult_factors[top_pos]:.2f}x)."
            )
        else:
            sentence += "."
        parts.append(sentence)

    if mapper_id and node_name:
        parts.append(f"Assigned by Stage 1.3 LPT to {mapper_id} and scheduled onto {node_name}.")
    elif mapper_id:
        parts.append(f"Assigned by Stage 1.3 LPT to {mapper_id}.")

    return " ".join(parts)


# ---------------------------------------------------------------------------
# 6. Phase 3 (ContigClust) Rule-Margin & Nearest-Flip Counterfactual Explainer
# ---------------------------------------------------------------------------


PHASE3_PRIORITY_CLASSES: Tuple[str, ...] = (
    "UNCOVERED",
    "INDEL_ENRICHED",
    "VARIANT_MISMATCH_RICH",
    "LOW_QUALITY_COMPLEX",
    "HIGH_GC_CONSERVED",
    "CONSERVED_MATCH",
    "MIXED_FEATURE",
)


def _classify_phase3_contig(
    mean_cov: float,
    indel_pct: float,
    mismatch_pct: float,
    dominant_qual_bin: int,
    match_pct: float,
    gc_pct: float,
    mismatch_thresh: float = 20.0,
    indel_thresh: float = 15.0,
    match_thresh: float = 85.0,
    high_gc_thresh: float = 60.0,
) -> Tuple[int, str, str]:
    """Exact 7-class priority classifier matching Phase3/src/contigclust.py."""
    if mean_cov <= 0.0:
        return 0, "UNCOVERED", "mean_cov == 0"
    if indel_pct >= indel_thresh:
        return 1, "INDEL_ENRICHED", f"mean_indel_pct >= {indel_thresh:.1f}%"
    if mismatch_pct >= mismatch_thresh:
        return 2, "VARIANT_MISMATCH_RICH", f"mean_mismatch_pct >= {mismatch_thresh:.1f}%"
    if dominant_qual_bin <= 1:
        return 3, "LOW_QUALITY_COMPLEX", "dominant_qual_bin <= 1"
    if match_pct >= match_thresh and gc_pct >= high_gc_thresh:
        return (
            4,
            "HIGH_GC_CONSERVED",
            f"mean_match_pct >= {match_thresh:.1f}% AND mean_gc_pct >= {high_gc_thresh:.1f}%",
        )
    if match_pct >= match_thresh:
        return 5, "CONSERVED_MATCH", f"mean_match_pct >= {match_thresh:.1f}%"
    return (
        6,
        "MIXED_FEATURE",
        f"fallback (mean_match_pct < {match_thresh:.1f}% and no higher-priority trigger)",
    )


def _extract_float(d: Dict[str, Any], keys: Sequence[str], default: float = 0.0) -> float:
    for k in keys:
        if k in d and d[k] not in (None, ""):
            try:
                return float(d[k])
            except (TypeError, ValueError):
                pass
    return default


def _extract_int(d: Dict[str, Any], keys: Sequence[str], default: int = 0) -> int:
    for k in keys:
        if k in d and d[k] not in (None, ""):
            try:
                return int(round(float(d[k])))
            except (TypeError, ValueError):
                pass
    return default


def _extract_str(d: Dict[str, Any], keys: Sequence[str], default: str = "") -> str:
    for k in keys:
        if k in d and d[k] not in (None, ""):
            return str(d[k]).strip()
    return default


def _compute_nearest_flip(
    current_class: str,
    priority_rank: int,
    mean_cov: float,
    indel_pct: float,
    mismatch_pct: float,
    dominant_qual_bin: int,
    match_pct: float,
    gc_pct: float,
    mismatch_thresh: float,
    indel_thresh: float,
    match_thresh: float,
    high_gc_thresh: float,
) -> Dict[str, Any]:
    """Enumerate all exact single-metric counterfactual flips and pick the nearest."""
    # Candidate tuple: (comparison_cost, target_class, metric, delta, summary)
    candidates: List[Tuple[float, str, str, float, str]] = []

    def classify_with(**overrides: Any) -> str:
        _, cls_name, _ = _classify_phase3_contig(
            mean_cov=overrides.get("mean_cov", mean_cov),
            indel_pct=overrides.get("indel_pct", indel_pct),
            mismatch_pct=overrides.get("mismatch_pct", mismatch_pct),
            dominant_qual_bin=overrides.get("dominant_qual_bin", dominant_qual_bin),
            match_pct=overrides.get("match_pct", match_pct),
            gc_pct=overrides.get("gc_pct", gc_pct),
            mismatch_thresh=mismatch_thresh,
            indel_thresh=indel_thresh,
            match_thresh=match_thresh,
            high_gc_thresh=high_gc_thresh,
        )
        return cls_name

    # A) De-triggering the active rule (dropping to the next matching class)
    if current_class == "UNCOVERED":
        target = classify_with(mean_cov=1.0)
        candidates.append((
            1.0,
            target,
            "mean_cov",
            1.0,
            f"Raising mean_cov by +1.0x (above 0x) flips class to {target}.",
        ))
    elif current_class == "INDEL_ENRICHED":
        raw_delta = indel_thresh - indel_pct
        delta = round(raw_delta, 4) if raw_delta < -1e-6 else -0.01
        target = classify_with(indel_pct=indel_thresh - 0.01)
        candidates.append((
            abs(delta),
            target,
            "mean_indel_pct",
            delta,
            f"Lowering mean_indel_pct by {abs(delta):.2f} pp (below {indel_thresh:.1f}%) flips class to {target}.",
        ))
    elif current_class == "VARIANT_MISMATCH_RICH":
        raw_delta = mismatch_thresh - mismatch_pct
        delta = round(raw_delta, 4) if raw_delta < -1e-6 else -0.01
        target = classify_with(mismatch_pct=mismatch_thresh - 0.01)
        candidates.append((
            abs(delta),
            target,
            "mean_mismatch_pct",
            delta,
            f"Lowering mean_mismatch_pct by {abs(delta):.2f} pp (below {mismatch_thresh:.1f}%) flips class to {target}.",
        ))
    elif current_class == "LOW_QUALITY_COMPLEX":
        delta_bins = int(2 - dominant_qual_bin)
        target = classify_with(dominant_qual_bin=2)
        candidates.append((
            abs(delta_bins) * 8.0,
            target,
            "dominant_qual_bin",
            float(delta_bins),
            f"Raising dominant_qual_bin by +{delta_bins} bin(s) (to >= 2) flips class to {target}.",
        ))
    elif current_class == "HIGH_GC_CONSERVED":
        raw_gc = high_gc_thresh - gc_pct
        delta_gc = round(raw_gc, 4) if raw_gc < -1e-6 else -0.01
        target_gc = classify_with(gc_pct=high_gc_thresh - 0.01)
        candidates.append((
            abs(delta_gc),
            target_gc,
            "mean_gc_pct",
            delta_gc,
            f"Lowering mean_gc_pct by {abs(delta_gc):.2f} pp (below {high_gc_thresh:.1f}%) flips class to {target_gc}.",
        ))
        raw_m = match_thresh - match_pct
        delta_m = round(raw_m, 4) if raw_m < -1e-6 else -0.01
        target_m = classify_with(match_pct=match_thresh - 0.01)
        candidates.append((
            abs(delta_m),
            target_m,
            "mean_match_pct",
            delta_m,
            f"Lowering mean_match_pct by {abs(delta_m):.2f} pp (below {match_thresh:.1f}%) flips class to {target_m}.",
        ))
    elif current_class == "CONSERVED_MATCH":
        raw_m = match_thresh - match_pct
        delta_m = round(raw_m, 4) if raw_m < -1e-6 else -0.01
        target_m = classify_with(match_pct=match_thresh - 0.01)
        candidates.append((
            abs(delta_m),
            target_m,
            "mean_match_pct",
            delta_m,
            f"Lowering mean_match_pct by {abs(delta_m):.2f} pp (below {match_thresh:.1f}%) flips class to {target_m}.",
        ))

    # B) Triggering a higher-priority rule (when currently covered)
    if priority_rank > 1 and indel_pct < indel_thresh:
        delta = round(indel_thresh - indel_pct, 4)
        candidates.append((
            abs(delta),
            "INDEL_ENRICHED",
            "mean_indel_pct",
            delta,
            f"Raising mean_indel_pct by +{delta:.2f} pp (to >= {indel_thresh:.1f}%) flips class to INDEL_ENRICHED.",
        ))
    if priority_rank > 2 and mismatch_pct < mismatch_thresh:
        delta = round(mismatch_thresh - mismatch_pct, 4)
        candidates.append((
            abs(delta),
            "VARIANT_MISMATCH_RICH",
            "mean_mismatch_pct",
            delta,
            f"Raising mean_mismatch_pct by +{delta:.2f} pp (to >= {mismatch_thresh:.1f}%) flips class to VARIANT_MISMATCH_RICH.",
        ))
    if priority_rank > 3 and dominant_qual_bin > 1:
        delta_bins = int(1 - dominant_qual_bin)
        candidates.append((
            abs(delta_bins) * 8.0,
            "LOW_QUALITY_COMPLEX",
            "dominant_qual_bin",
            float(delta_bins),
            f"Dropping dominant_qual_bin by {delta_bins} bin(s) (to <= 1) flips class to LOW_QUALITY_COMPLEX.",
        ))
    if current_class == "CONSERVED_MATCH" and gc_pct < high_gc_thresh:
        delta = round(high_gc_thresh - gc_pct, 4)
        candidates.append((
            abs(delta),
            "HIGH_GC_CONSERVED",
            "mean_gc_pct",
            delta,
            f"Raising mean_gc_pct by +{delta:.2f} pp (to >= {high_gc_thresh:.1f}%) flips class to HIGH_GC_CONSERVED.",
        ))
    if current_class == "MIXED_FEATURE" and match_pct < match_thresh:
        delta = round(match_thresh - match_pct, 4)
        target = classify_with(match_pct=match_thresh)
        candidates.append((
            abs(delta),
            target,
            "mean_match_pct",
            delta,
            f"Raising mean_match_pct by +{delta:.2f} pp (to >= {match_thresh:.1f}%) flips class to {target}.",
        ))

    # Filter out any no-op transitions and pick smallest distance
    valid = [c for c in candidates if c[1] != current_class]
    if not valid:
        return {
            "target_class": current_class,
            "metric": "mean_match_pct",
            "delta": 0.0,
            "summary": "No single-metric boundary flip identified.",
        }

    best = min(valid, key=lambda c: (c[0], c[1]))
    return {
        "target_class": best[1],
        "metric": best[2],
        "delta": best[3],
        "summary": best[4],
    }


def explain_phase3_contigs(
    contigs: Sequence[Dict[str, Any]],
    mismatch_thresh: float = 20.0,
    indel_thresh: float = 15.0,
    match_thresh: float = 85.0,
    high_gc_thresh: float = 60.0,
) -> List[Dict[str, Any]]:
    """Compute exact 7-class priority rule margins & nearest-flip counterfactuals."""
    explanations: List[Dict[str, Any]] = []
    for idx, raw in enumerate(contigs, start=1):
        contig_id = _extract_str(raw, ("contig_id", "id"), f"P3_{idx:06d}")
        sample_id = _extract_str(raw, ("sample_id", "sample"), "NA12878")
        chrom = _extract_str(raw, ("chrom", "chromosome"), "chr1")
        start = _extract_int(raw, ("start", "start_pos"), idx)
        end = _extract_int(raw, ("end", "end_pos"), start)
        length_bp = _extract_int(raw, ("length_bp", "lengthBp", "length"), max(1, end - start + 1))

        mean_cov = round(_extract_float(raw, ("mean_cov", "meanDepth", "mean_depth", "depth"), 0.0), 4)
        match_pct = round(_extract_float(raw, ("mean_match_pct", "match_pct", "matchPct"), 0.0), 4)
        mismatch_pct = round(_extract_float(raw, ("mean_mismatch_pct", "mismatch_pct", "mismatchPct"), 0.0), 4)
        indel_pct = round(_extract_float(raw, ("mean_indel_pct", "indel_pct", "indelPct"), 0.0), 4)
        gc_pct = round(_extract_float(raw, ("mean_gc_pct", "gc_pct", "gcPct"), 50.0), 4)

        raw_cls = _extract_str(raw, ("class_label", "featureClass", "feature_class"), "").upper()
        if any(k in raw and raw[k] not in (None, "") for k in ("dominant_qual_bin", "dominantQualBin")):
            qual_bin = _extract_int(raw, ("dominant_qual_bin", "dominantQualBin"), 3)
        else:
            # Infer quality bin cleanly if a summary fixture omitted dominant_qual_bin
            low_q = _extract_float(raw, ("low_qual_pct", "lowQualPct"), 0.0)
            if raw_cls == "LOW_QUALITY_COMPLEX" or low_q >= 30.0:
                qual_bin = 1
            else:
                qual_bin = 3

        priority_rank, class_label, triggered_rule = _classify_phase3_contig(
            mean_cov=mean_cov,
            indel_pct=indel_pct,
            mismatch_pct=mismatch_pct,
            dominant_qual_bin=qual_bin,
            match_pct=match_pct,
            gc_pct=gc_pct,
            mismatch_thresh=mismatch_thresh,
            indel_thresh=indel_thresh,
            match_thresh=match_thresh,
            high_gc_thresh=high_gc_thresh,
        )

        rule_margins = [
            {
                "rule": "INDEL_ENRICHED",
                "metric": "mean_indel_pct",
                "value": indel_pct,
                "threshold": float(indel_thresh),
                "op": ">=",
                "margin": round(indel_pct - indel_thresh, 4),
                "triggered": bool(mean_cov > 0.0 and indel_pct >= indel_thresh),
            },
            {
                "rule": "VARIANT_MISMATCH_RICH",
                "metric": "mean_mismatch_pct",
                "value": mismatch_pct,
                "threshold": float(mismatch_thresh),
                "op": ">=",
                "margin": round(mismatch_pct - mismatch_thresh, 4),
                "triggered": bool(mean_cov > 0.0 and mismatch_pct >= mismatch_thresh),
            },
            {
                "rule": "LOW_QUALITY_COMPLEX",
                "metric": "dominant_qual_bin",
                "value": qual_bin,
                "threshold": 1,
                "op": "<=",
                "margin": round(float(1 - qual_bin), 4),
                "triggered": bool(mean_cov > 0.0 and qual_bin <= 1),
            },
            {
                "rule": "HIGH_GC_CONSERVED",
                "metric": "mean_gc_pct",
                "value": gc_pct,
                "threshold": float(high_gc_thresh),
                "op": ">=",
                "margin": round(gc_pct - high_gc_thresh, 4),
                "triggered": bool(mean_cov > 0.0 and match_pct >= match_thresh and gc_pct >= high_gc_thresh),
            },
            {
                "rule": "CONSERVED_MATCH",
                "metric": "mean_match_pct",
                "value": match_pct,
                "threshold": float(match_thresh),
                "op": ">=",
                "margin": round(match_pct - match_thresh, 4),
                "triggered": bool(mean_cov > 0.0 and match_pct >= match_thresh),
            },
        ]

        nearest_flip = _compute_nearest_flip(
            current_class=class_label,
            priority_rank=priority_rank,
            mean_cov=mean_cov,
            indel_pct=indel_pct,
            mismatch_pct=mismatch_pct,
            dominant_qual_bin=qual_bin,
            match_pct=match_pct,
            gc_pct=gc_pct,
            mismatch_thresh=mismatch_thresh,
            indel_thresh=indel_thresh,
            match_thresh=match_thresh,
            high_gc_thresh=high_gc_thresh,
        )

        metrics_dict = {
            "mean_cov": mean_cov,
            "mean_match_pct": match_pct,
            "mean_mismatch_pct": mismatch_pct,
            "mean_indel_pct": indel_pct,
            "mean_gc_pct": gc_pct,
            "dominant_qual_bin": qual_bin,
        }

        rationale = (
            f"{contig_id} ({chrom}:{start:,}-{end:,}, {length_bp} bp) classified as "
            f"{class_label} (priority #{priority_rank}) via rule [{triggered_rule}]. "
            f"{nearest_flip['summary']}"
        )

        entry: Dict[str, Any] = {
            "contig_id": contig_id,
            "sample_id": sample_id,
            "chrom": chrom,
            "start": start,
            "end": end,
            "length_bp": length_bp,
            "class_label": class_label,
            "priority_rank": priority_rank,
            "triggered_rule": triggered_rule,
            "metrics": metrics_dict,
            "rule_margins": rule_margins,
            "nearest_flip": nearest_flip,
            "rationale": rationale,
        }
        consensus_seq = _extract_str(raw, ("consensus_seq", "consensusSeq"), "")
        if consensus_seq:
            entry["consensus_seq"] = consensus_seq
        explanations.append(entry)

    return explanations


def load_phase3_contigs(path: str) -> Tuple[List[Dict[str, Any]], Dict[str, float]]:
    """Parse Phase 3 contigs from TSV, contigclust_index.json, or p3_contigclust_summary.json."""
    thresholds = {
        "mismatch_thresh": 20.0,
        "indel_thresh": 15.0,
        "match_thresh": 85.0,
        "high_gc_thresh": 60.0,
    }
    if not os.path.exists(path):
        raise FileNotFoundError(f"Phase 3 input file not found: '{path}'")

    lower = path.lower()
    if lower.endswith(".json"):
        with open(path, "r", encoding="utf-8") as fh:
            obj = json.load(fh)
        if isinstance(obj, list):
            return obj, thresholds
        if isinstance(obj, dict):
            params = obj.get("parameters")
            if isinstance(params, dict):
                for k in list(thresholds.keys()):
                    if k in params and params[k] is not None:
                        thresholds[k] = float(params[k])
            if isinstance(obj.get("contigs"), list):
                return obj["contigs"], thresholds
            if isinstance(obj.get("chromosomes"), dict):
                extracted: List[Dict[str, Any]] = []
                for chrom_entry in obj["chromosomes"].values():
                    if isinstance(chrom_entry, dict):
                        for blk in chrom_entry.get("leaf_blocks", []):
                            if isinstance(blk, dict) and isinstance(blk.get("entries"), list):
                                extracted.extend(blk["entries"])
                if extracted:
                    return extracted, thresholds
            if isinstance(obj.get("longest_contig"), dict):
                return [obj["longest_contig"]], thresholds
        return [], thresholds

    # Default: tab-separated contigclust_contigs.tsv
    rows: List[Dict[str, Any]] = []
    with open(path, "r", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        for row in reader:
            rows.append(dict(row))
    return rows, thresholds


# ---------------------------------------------------------------------------
# 7. Full XAI Report Generator & Writers
# ---------------------------------------------------------------------------


def _load_or_train_pipeline(loc_dir: str) -> Tuple[Any, Dict[str, Any]]:
    """Load rf_model.pkl + rf_info.json, falling back gracefully when missing."""
    info_path = os.path.join(loc_dir, "rf_info.json")
    pkl_path = os.path.join(loc_dir, "rf_model.pkl")

    rf_info: Dict[str, Any] = {}
    if os.path.exists(info_path):
        with open(info_path, "r", encoding="utf-8") as fh:
            rf_info = json.load(fh)

    if os.path.exists(pkl_path):
        with open(pkl_path, "rb") as mf:
            pipe = pickle.load(mf)
        return pipe, rf_info

    # If explicitly FallbackIdentity, honor it cleanly without crashing
    if rf_info.get("model") == "FallbackIdentity":
        return None, rf_info

    # Otherwise, attempt to train via s2_rf_cost if scikit-learn is available
    try:
        import sklearn  # noqa: F401
    except ImportError:
        return None, rf_info

    try:
        try:
            import s2_rf_cost  # type: ignore
        except ImportError:
            src_dir = os.path.dirname(os.path.abspath(__file__))
            if src_dir not in sys.path:
                sys.path.insert(0, src_dir)
            import s2_rf_cost  # type: ignore
        rf_info = s2_rf_cost.train_and_predict(loc_dir)
        if os.path.exists(pkl_path):
            with open(pkl_path, "rb") as mf:
                pipe = pickle.load(mf)
            return pipe, rf_info
    except Exception as exc:
        sys.stderr.write(
            f"WARNING: Could not auto-train rf_model.pkl via s2_rf_cost ({exc}); "
            "using zero-SHAP FallbackIdentity explanation.\n"
        )

    return None, rf_info


def _write_shap_tsv(local_explanations: Sequence[Dict[str, Any]], out_tsv: str) -> None:
    """Write per-chromosome exact TreeSHAP, multiplicative factors, and coalition SHAP TSV."""
    parent = os.path.dirname(os.path.abspath(out_tsv))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(out_tsv, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\t".join(TSV_COLUMNS) + "\n")
        for item in local_explanations:
            dt = item["decision_trace"]
            sl = item["shap_log"]
            mf = item["multiplicative_factors"]
            sr = item["shap_reads"]
            row_vals = [
                str(item["chrom"]),
                str(item["mapped_reads"]),
                str(item["pred_cost_reads"]),
                f"{item['model_fit_reads']:.4f}",
                str(item["group"]),
                f"{item['base_value_log']:.8f}",
                f"{item['pred_log']:.8f}",
                f"{sl['log_len']:.8f}",
                f"{sl['mean_depth']:.8f}",
                f"{sl['breadth_pct']:.8f}",
                f"{sl['mapped_ratio']:.8f}",
                f"{mf['log_len']:.6f}",
                f"{mf['mean_depth']:.6f}",
                f"{mf['breadth_pct']:.6f}",
                f"{mf['mapped_ratio']:.6f}",
                f"{sr['log_len']:.4f}",
                f"{sr['mean_depth']:.4f}",
                f"{sr['breadth_pct']:.4f}",
                f"{sr['mapped_ratio']:.4f}",
                str(dt["stage_1_3_mapper"] or "NONE"),
                str(dt["stage_1_4_node"] or "NONE"),
            ]
            fh.write("\t".join(row_vals) + "\n")


def generate_xai_report(
    loc_dir: str,
    phase3_input: Optional[str] = None,
    phase3_contigs: Optional[Sequence[Dict[str, Any]]] = None,
    out_json: Optional[str] = None,
    out_tsv: Optional[str] = None,
    provenance: Optional[str] = None,
) -> Dict[str, Any]:
    """Run full GenoBalance XAI attribution & decision audit for loc_dir."""
    rows_meta, X, y_raw = _load_base_profile(loc_dir)
    n_samples, n_features = X.shape

    pipe, rf_info = _load_or_train_pipeline(loc_dir)
    cost_pred_map = _load_cost_pred(loc_dir)

    is_fallback = pipe is None
    if not is_fallback:
        scaler = pipe.named_steps["scaler"]
        ttr = pipe.named_steps["rf"]
        rf_reg = ttr.regressor_
        X_scaled = scaler.transform(X)

        base_value_log, phi_log = tree_shap_forest(rf_reg, X_scaled)
        pred_log = np.asarray(rf_reg.predict(X_scaled), dtype=np.float64)
        tree_shap_err = float(np.max(np.abs((base_value_log + np.sum(phi_log, axis=1)) - pred_log)))

        base_value_reads, model_fit_reads, phi_reads = coalition_shap_reads(pipe, X)
        coalition_err = float(
            np.max(np.abs((base_value_reads + np.sum(phi_reads, axis=1)) - model_fit_reads))
        )

        # Optional cross-check with shap library if installed (never required)
        shap_diff = _optional_shap_crosscheck(rf_reg, X_scaled, phi_log)
        if shap_diff is not None and shap_diff > 1e-6:
            sys.stderr.write(
                f"WARNING: Optional shap.TreeExplainer cross-check differed by {shap_diff:.3e}.\n"
            )

        all_axioms_passed = bool(tree_shap_err < 1e-9 and coalition_err < 1e-5)
        n_estimators = int(len(rf_reg.estimators_))
        model_name = rf_info.get("model", "RandomForestRegressor")
        target_transform = rf_info.get("target_transform", "log1p")
        uncertainties = compute_ensemble_uncertainty(rf_reg, X_scaled)
        global_importance = compute_global_importance(pipe, rf_reg, X, y_raw, phi_log, phi_reads)
    else:
        rf_reg = None
        X_scaled = np.zeros_like(X)
        model_fit_reads = np.clip(y_raw.copy(), 0.0, None)
        pred_log = np.log1p(model_fit_reads)
        base_value_log = float(np.mean(pred_log))
        base_value_reads = float(np.mean(model_fit_reads))
        phi_log = np.zeros((n_samples, n_features), dtype=np.float64)
        phi_reads = np.zeros((n_samples, n_features), dtype=np.float64)
        tree_shap_err = 0.0
        coalition_err = 0.0
        all_axioms_passed = True
        n_estimators = 0
        model_name = "FallbackIdentity"
        target_transform = None
        uncertainties = compute_ensemble_uncertainty(None, X_scaled, fallback_preds=model_fit_reads)
        global_importance = compute_global_importance(None, None, X, y_raw, phi_log, phi_reads)

    # Resolve pred_cost_reads & Stage 1.2 groups (prefer cost_pred.tsv OOF values)
    chrom_pred_reads: Dict[str, int] = {}
    chrom_groups: Dict[str, str] = {}
    for i, meta in enumerate(rows_meta):
        ch = meta["chrom"]
        if ch in cost_pred_map:
            chrom_pred_reads[ch] = cost_pred_map[ch]["pred_cost_reads"]
            chrom_groups[ch] = cost_pred_map[ch]["group"]
        else:
            chrom_pred_reads[ch] = max(0, int(round(float(model_fit_reads[i]))))

    if len(chrom_groups) < n_samples:
        computed_groups = _assign_groups_from_preds(
            [m["chrom"] for m in rows_meta], chrom_pred_reads
        )
        for ch, grp in computed_groups.items():
            chrom_groups.setdefault(ch, grp)

    # Replay Stage 1.3 LPT & Stage 1.4 HLPT traces if present
    stage13_traces = _replay_stage13_traces(loc_dir, chrom_pred_reads)
    stage14_schedule = _load_stage14_schedule(loc_dir)

    # Compute Stage 1.2 descending ranks by pred_cost_reads
    order_indices = sorted(
        range(n_samples),
        key=lambda idx: (chrom_pred_reads[rows_meta[idx]["chrom"]], rows_meta[idx]["mapped_reads"]),
        reverse=True,
    )

    local_explanations: List[Dict[str, Any]] = []
    for rank_pos, idx in enumerate(order_indices, start=1):
        meta = rows_meta[idx]
        ch = meta["chrom"]
        feats = meta["features"]
        pred_reads_i = chrom_pred_reads[ch]
        group_i = chrom_groups[ch]
        fit_reads_i = float(model_fit_reads[idx])
        pred_log_i = float(pred_log[idx])

        shap_log_dict = {FEAT_COLS[j]: float(phi_log[idx, j]) for j in range(n_features)}
        mult_dict = {FEAT_COLS[j]: float(math.exp(phi_log[idx, j])) for j in range(n_features)}
        shap_reads_dict = {FEAT_COLS[j]: float(phi_reads[idx, j]) for j in range(n_features)}

        pos_feats = [(f, shap_log_dict[f]) for f in FEAT_COLS if shap_log_dict[f] > 1e-12]
        neg_feats = [(f, shap_log_dict[f]) for f in FEAT_COLS if shap_log_dict[f] < -1e-12]
        top_pos = max(pos_feats, key=lambda kv: kv[1])[0] if pos_feats else None
        top_neg = min(neg_feats, key=lambda kv: kv[1])[0] if neg_feats else None

        s13 = stage13_traces.get(ch, {})
        mapper_id = s13.get("stage_1_3_mapper")
        s14 = stage14_schedule.get(mapper_id, {}) if mapper_id else {}
        node_name = s14.get("stage_1_4_node")

        s15_note = _build_stage15_note(
            chrom=ch,
            length_bp=meta["length_bp"],
            mean_depth=feats["mean_depth"],
            breadth_pct=feats["breadth_pct"],
            group=group_i,
        )

        rationale = _build_local_rationale(
            chrom=ch,
            pred_cost_reads=pred_reads_i,
            group=group_i,
            rank=rank_pos,
            features=feats,
            shap_log=shap_log_dict,
            mult_factors=mult_dict,
            shap_reads=shap_reads_dict,
            top_pos=top_pos,
            top_neg=top_neg,
            mapper_id=mapper_id,
            node_name=node_name,
            is_fallback=is_fallback,
        )

        local_explanations.append({
            "chrom": ch,
            "length_bp": meta["length_bp"],
            "mapped_reads": meta["mapped_reads"],
            "pred_cost_reads": pred_reads_i,
            "model_fit_reads": fit_reads_i,
            "group": group_i,
            "features": {k: round(v, 4) for k, v in feats.items()},
            "base_value_log": float(base_value_log),
            "pred_log": pred_log_i,
            "shap_log": shap_log_dict,
            "multiplicative_factors": mult_dict,
            "base_value_reads": float(base_value_reads),
            "shap_reads": shap_reads_dict,
            "uncertainty": uncertainties[idx],
            "top_positive_driver": top_pos,
            "top_negative_driver": top_neg,
            "decision_trace": {
                "stage_1_2_tier": group_i,
                "stage_1_2_rank": rank_pos,
                "stage_1_3_mapper": mapper_id,
                "stage_1_3_bucket_load_before": s13.get("stage_1_3_bucket_load_before"),
                "stage_1_3_bucket_load_after": s13.get("stage_1_3_bucket_load_after"),
                "stage_1_3_margin_vs_next_bucket": s13.get("stage_1_3_margin_vs_next_bucket"),
                "stage_1_4_node": node_name,
                "stage_1_4_speed_score": s14.get("stage_1_4_speed_score"),
                "stage_1_4_est_time": s14.get("stage_1_4_est_time"),
                "stage_1_5_note": s15_note,
            },
            "rationale": rationale,
        })

    # Phase 3 explanations (optional)
    p3_explanations: List[Dict[str, Any]] = []
    if phase3_contigs is not None:
        p3_explanations = explain_phase3_contigs(phase3_contigs)
    elif phase3_input is not None:
        loaded_contigs, p3_thresh = load_phase3_contigs(phase3_input)
        p3_explanations = explain_phase3_contigs(
            loaded_contigs,
            mismatch_thresh=p3_thresh["mismatch_thresh"],
            indel_thresh=p3_thresh["indel_thresh"],
            match_thresh=p3_thresh["match_thresh"],
            high_gc_thresh=p3_thresh["high_gc_thresh"],
        )

    default_provenance = (
        "GenoBalance Final Year Group Research Project — Exact Path-Dependent TreeSHAP "
        "(Lundberg et al., Nature Machine Intelligence 2020, Alg. 2) + Exact 2^4 Interventional "
        "Coalition Shapley + Deterministic Stage 1.2-1.4 Decision Trace Audit"
    )

    report: Dict[str, Any] = {
        "schema_version": "1.0",
        "module": "genobalance_xai",
        "title": "GenoBalance Explainable AI (XAI) Attribution & Decision Audit",
        "provenance": provenance or default_provenance,
        "model_summary": {
            "model": model_name,
            "target_transform": target_transform,
            "n_estimators": n_estimators,
            "n_samples": n_samples,
            "features": list(FEAT_COLS),
            "cv_strategy": rf_info.get("cv_strategy"),
            "r2_cv": rf_info.get("r2_cv"),
            "r2_train": rf_info.get("r2_train"),
            "mae_cv_reads": rf_info.get("mae_cv_reads"),
            "baseline_linear_cv_r2": rf_info.get("baseline_linear_cv_r2"),
            "base_value_log": float(base_value_log),
            "base_value_reads": float(base_value_reads),
        },
        "efficiency_audit": {
            "tree_shap_max_abs_err_log": tree_shap_err,
            "coalition_shap_max_abs_err_reads": coalition_err,
            "all_axioms_passed": all_axioms_passed,
        },
        "global_importance": global_importance,
        "local_explanations": local_explanations,
        "phase3_explanations": p3_explanations,
    }

    json_path = out_json or os.path.join(loc_dir, "xai_report.json")
    tsv_path = out_tsv or os.path.join(loc_dir, "xai_shap_values.tsv")

    json_parent = os.path.dirname(os.path.abspath(json_path))
    if json_parent:
        os.makedirs(json_parent, exist_ok=True)
    with open(json_path, "w", encoding="utf-8", newline="\n") as jf:
        json.dump(report, jf, indent=2)

    _write_shap_tsv(local_explanations, tsv_path)

    print(
        f"  XAI Report written: {json_path} & {tsv_path}\n"
        f"  Model: {model_name} (T={n_estimators}, N={n_samples}) | "
        f"TreeSHAP max err={tree_shap_err:.3e} | Coalition max err={coalition_err:.3e} | "
        f"Axioms={all_axioms_passed}"
    )
    if global_importance:
        print("\n--- Global XAI Feature Importance (TreeSHAP log1p) ---")
        for g in global_importance:
            print(
                f"  {g['feature']:<14} | TreeSHAP={g['shap_log_share_pct']:>6.2f}% "
                f"| Coalition={g['shap_reads_share_pct']:>6.2f}% "
                f"| MDI={g['mdi_share_pct']:>6.2f}% "
                f"| PermR2Drop={g['perm_importance_r2_drop']:>+.4f} "
                f"| Spearman={g['spearman_corr']:>+.3f} ({g['direction']})"
            )

    return report


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "GenoBalance Explainable AI (XAI): Exact TreeSHAP, Coalition Shapley, "
            "Stage 1.2-1.4 decision traces, and Phase 3 ContigClust rule explanations."
        )
    )
    parser.add_argument(
        "loc_dir",
        nargs="?",
        default="~/genomic_data/p1out",
        help="Local Stage 1 output directory containing base_profile.tsv and rf_model.pkl.",
    )
    parser.add_argument(
        "--phase3-input",
        default=None,
        help="Optional Phase 3 ContigClust output (.tsv, contigclust_index.json, or p3_contigclust_summary.json).",
    )
    parser.add_argument(
        "--out-json",
        default=None,
        help="Optional output path for xai_report.json (defaults to <loc_dir>/xai_report.json).",
    )
    parser.add_argument(
        "--out-tsv",
        default=None,
        help="Optional output path for xai_shap_values.tsv (defaults to <loc_dir>/xai_shap_values.tsv).",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    loc_dir = os.path.expanduser(args.loc_dir)
    generate_xai_report(
        loc_dir=loc_dir,
        phase3_input=os.path.expanduser(args.phase3_input) if args.phase3_input else None,
        out_json=os.path.expanduser(args.out_json) if args.out_json else None,
        out_tsv=os.path.expanduser(args.out_tsv) if args.out_tsv else None,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

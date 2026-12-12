#!/usr/bin/env python3
"""
tests/test_xai_explainability.py — Comprehensive Verification Suite for GenoBalance XAI.

Final Year Group Research Project (GenoBalance).
Verifies exact mathematical properties, decision trace fidelity, Phase 3 ContigClust
counterfactual validity, CLI & edge-case resilience, and verified dataset integrity:
  1. Exact Path-Dependent TreeSHAP (Lundberg et al., 2020 Alg. 2) against an
     independent brute-force 2^M conditional-expectation Shapley oracle (< 1e-12),
     Efficiency Axiom (< 1e-10), Multiplicative Reconstruction (< 1e-10 rel err),
     and Dummy Feature Axiom (exact 0.0).
  2. Exact 2^4 Interventional Coalition Shapley values in raw read-count space
     against an independent loop oracle and Efficiency Axiom (< 1e-5).
  3. Global importance shares (summing to 100.0 +/- 0.15), finite permutation
     importance, Spearman rank correlation bounds [-1, 1], 100-tree ensemble
     uncertainty monotonicity (p10 <= median <= p90), and Stage 1.2 -> 1.3 -> 1.4
     decision trace parity with cost_pred.tsv, partition.tsv, and schedule.tsv.
  4. Phase 3 (ContigClust) 7-class priority rule margins, counterfactual
     nearest-flip boundary verification, and TSV/index/summary loaders.
  5. Edge cases (missing rf_model.pkl / FallbackIdentity, n_samples=1) and
     subprocess CLI execution producing xai_report.json & 21-column TSV.
  6. Verified dataset integrity for data/xai_verified.json.
"""

from __future__ import annotations

import builtins
import csv
import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Sequence, Tuple

import numpy as np
import pytest
from sklearn.compose import TransformedTargetRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import MinMaxScaler

REPO_ROOT = Path(__file__).resolve().parents[1]
PHASE1_SRC = REPO_ROOT / "Phase1" / "src"
PHASE3_SRC = REPO_ROOT / "Phase3" / "src"
S2_XAI_SCRIPT = PHASE1_SRC / "s2_xai.py"
XAI_VERIFIED_PATH = REPO_ROOT / "data" / "xai_verified.json"

if str(PHASE1_SRC) not in sys.path:
    sys.path.insert(0, str(PHASE1_SRC))

import s1_sampler  # noqa: E402
import s2_rf_cost  # noqa: E402
import s2_xai  # noqa: E402
import s3_partitioner  # noqa: E402
import s4_hlpt_scheduler  # noqa: E402


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


contigclust = _load_module("xai_test_contigclust", PHASE3_SRC / "contigclust.py")


# ---------------------------------------------------------------------------
# Independent Mathematical Oracles & Synthetic Fixture Builders
# ---------------------------------------------------------------------------


def _brute_force_tree_cond_exp(
    tree_: Any,
    x_f32: np.ndarray,
    subset_mask: int,
) -> float:
    """Independent Algorithm-1 recursive conditional expectation E[f(X) | X_S = x_S]."""
    children_left = tree_.children_left
    children_right = tree_.children_right
    features = tree_.feature
    thresholds = tree_.threshold
    values = tree_.value.reshape(-1)
    weights = (
        tree_.weighted_n_node_samples
        if hasattr(tree_, "weighted_n_node_samples")
        else tree_.n_node_samples
    )

    def eval_node(node_idx: int) -> float:
        left = int(children_left[node_idx])
        if left < 0:
            return float(values[node_idx])
        right = int(children_right[node_idx])
        feat = int(features[node_idx])
        if (subset_mask >> feat) & 1:
            if float(x_f32[feat]) <= float(thresholds[node_idx]):
                return eval_node(left)
            return eval_node(right)
        w_parent = float(weights[node_idx])
        if w_parent <= 0.0:
            return 0.0
        return (
            (float(weights[left]) / w_parent) * eval_node(left)
            + (float(weights[right]) / w_parent) * eval_node(right)
        )

    return eval_node(0)


def _brute_force_tree_shap_single(tree_: Any, x_row: Sequence[float]) -> Tuple[float, np.ndarray]:
    """Independent brute-force 2^M exact Path-Dependent TreeSHAP oracle for one tree."""
    x_f32 = np.asarray(x_row, dtype=np.float32).ravel()
    m = int(x_f32.shape[0])
    n_subsets = 1 << m
    v_vals = [_brute_force_tree_cond_exp(tree_, x_f32, mask) for mask in range(n_subsets)]

    fact = [math.factorial(k) for k in range(m + 1)]
    denom = float(fact[m])
    phi = np.zeros(m, dtype=np.float64)
    for j in range(m):
        bit = 1 << j
        for mask in range(n_subsets):
            if mask & bit:
                continue
            s_size = bin(mask).count("1")
            w = (fact[s_size] * fact[m - s_size - 1]) / denom
            phi[j] += w * (v_vals[mask | bit] - v_vals[mask])
    return v_vals[0], phi


def _tree_has_repeated_feature_path(tree_: Any) -> bool:
    """Return True if any root-to-leaf path splits on the same feature twice."""
    children_left = tree_.children_left
    children_right = tree_.children_right
    features = tree_.feature

    def dfs(node_idx: int, seen: set) -> bool:
        left = int(children_left[node_idx])
        if left < 0:
            return False
        feat = int(features[node_idx])
        if feat in seen:
            return True
        next_seen = seen | {feat}
        return dfs(left, next_seen) or dfs(int(children_right[node_idx]), next_seen)

    return dfs(0, set())


def _brute_force_coalition_shap_reads(pipe: Any, X: np.ndarray) -> Tuple[float, np.ndarray]:
    """Independent unvectorized loop oracle for exact 2^M interventional Shapley values."""
    X_arr = np.asarray(X, dtype=np.float64)
    n_samples, m = X_arr.shape
    n_subsets = 1 << m
    fact = [math.factorial(k) for k in range(m + 1)]
    denom = float(fact[m])

    base_preds = np.clip(np.asarray(pipe.predict(X_arr), dtype=np.float64), 0.0, None)
    base_val = float(np.mean(base_preds))
    phi = np.zeros((n_samples, m), dtype=np.float64)

    for i in range(n_samples):
        v = np.zeros(n_subsets, dtype=np.float64)
        for mask in range(n_subsets):
            hybrids = X_arr.copy()
            for j in range(m):
                if (mask >> j) & 1:
                    hybrids[:, j] = X_arr[i, j]
            preds = np.clip(np.asarray(pipe.predict(hybrids), dtype=np.float64), 0.0, None)
            v[mask] = float(np.mean(preds))
        for j in range(m):
            bit = 1 << j
            for mask in range(n_subsets):
                if mask & bit:
                    continue
                s_size = bin(mask).count("1")
                w = (fact[s_size] * fact[m - s_size - 1]) / denom
                phi[i, j] += w * (v[mask | bit] - v[mask])
    return base_val, phi


DEFAULT_CHROM_SPECS: List[Tuple[str, int, int, int, float, float]] = [
    ("1", 249_250_621, 12_800_000, 77_000, 91.5, 5.10),
    ("2", 243_199_373, 13_700_000, 73_000, 95.2, 5.60),
    ("3", 198_022_430, 11_200_000, 54_000, 96.1, 5.65),
    ("4", 191_154_276, 10_900_000, 54_500, 95.8, 5.70),
    ("5", 180_915_260, 10_300_000, 53_900, 95.4, 5.68),
    ("6", 171_115_067, 9_600_000, 48_000, 94.9, 5.61),
    ("7", 159_138_663, 8_800_000, 44_000, 94.0, 5.53),
    ("X", 155_270_560, 8_940_000, 44_500, 96.2, 4.89),
    ("9", 141_213_431, 6_700_000, 38_000, 84.5, 4.74),
    ("10", 135_534_747, 7_400_000, 35_000, 93.2, 5.45),
    ("22", 51_304_566, 2_100_000, 18_000, 68.4, 4.09),
    ("MT", 16_569, 450_000, 2_000, 99.9, 1020.50),
]


def _write_base_profile(
    loc_dir: Path,
    rows: Sequence[Tuple[str, int, int, float, float, float, float]],
) -> Path:
    """Write a canonical Stage 1.1 base_profile.tsv directly."""
    loc_dir.mkdir(parents=True, exist_ok=True)
    path = loc_dir / "base_profile.tsv"
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("chrom\tlength_bp\tmapped_reads\tlog_len\tmean_depth\tbreadth_pct\tmapped_ratio\n")
        for chrom, length_bp, mapped, log_len, depth, breadth, ratio in rows:
            fh.write(
                f"{chrom}\t{length_bp}\t{mapped}\t{log_len:.6f}\t"
                f"{depth:.6f}\t{breadth:.4f}\t{ratio:.6f}\n"
            )
    return path


def _build_full_stage1_dir(
    loc_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    chrom_specs: Sequence[Tuple[str, int, int, int, float, float]] = DEFAULT_CHROM_SPECS,
    n_mappers: int = 4,
) -> Path:
    """Run real Stage 1.1 -> 1.2 -> 1.3 -> 1.4 in loc_dir (mocking only samtools coverage)."""
    loc_dir.mkdir(parents=True, exist_ok=True)
    with open(loc_dir / "idx.txt", "w", encoding="utf-8", newline="\n") as fh:
        for chrom, length, mapped, unmapped, _, _ in chrom_specs:
            fh.write(f"{chrom}\t{length}\t{mapped}\t{unmapped}\n")
        fh.write("*\t0\t0\t12000\n")

    cov_lines = ["#rname\tstartpos\tendpos\tnumreads\tcovbases\tcoverage\tmeandepth\tmeanbaseq\tmeanmapq"]
    for chrom, length, mapped, _, breadth, depth in chrom_specs:
        cov_bases = int(length * breadth / 100.0)
        cov_lines.append(f"{chrom}\t1\t{length}\t{mapped // 50}\t{cov_bases}\t{breadth}\t{depth}\t36.0\t55.0")
    cov_stdout = "\n".join(cov_lines) + "\n"

    with monkeypatch.context() as mp:
        mp.setattr(
            s1_sampler.subprocess,
            "run",
            lambda *args, **kwargs: SimpleNamespace(stdout=cov_stdout, stderr="", returncode=0),
        )
        s1_sampler.extract_and_normalize(str(loc_dir))

    s2_rf_cost.train_and_predict(str(loc_dir))
    s3_partitioner.run_partitioner(str(loc_dir), n_mappers=n_mappers)

    with open(loc_dir / "nodes.tsv", "w", encoding="utf-8", newline="\n") as fh:
        fh.write("node\tcores\tram_mb\tspeed_score\n")
        fh.write("node-fast\t8\t16384\t128.0\n")
        fh.write("node-med\t4\t8192\t32.0\n")
        fh.write("node-slow\t2\t4096\t8.0\n")

    s4_hlpt_scheduler.run_scheduler(str(loc_dir))
    return loc_dir


def _apply_nearest_flip_and_reclassify(
    explanation: Dict[str, Any],
    mismatch_thresh: float = 20.0,
    indel_thresh: float = 15.0,
    match_thresh: float = 85.0,
    high_gc_thresh: float = 60.0,
    epsilon: float = 0.01,
) -> str:
    """Apply a contig explanation's nearest_flip delta (+/- epsilon) and re-classify."""
    m = dict(explanation["metrics"])
    nf = explanation["nearest_flip"]
    metric = nf["metric"]
    delta = float(nf["delta"])

    if metric == "dominant_qual_bin":
        m["dominant_qual_bin"] = int(round(m["dominant_qual_bin"] + delta))
    else:
        step = delta + (epsilon if delta >= 0.0 else -epsilon)
        m[metric] = float(m[metric]) + step

    _, new_class, _ = s2_xai._classify_phase3_contig(
        mean_cov=float(m["mean_cov"]),
        indel_pct=float(m["mean_indel_pct"]),
        mismatch_pct=float(m["mean_mismatch_pct"]),
        dominant_qual_bin=int(m["dominant_qual_bin"]),
        match_pct=float(m["mean_match_pct"]),
        gc_pct=float(m["mean_gc_pct"]),
        mismatch_thresh=mismatch_thresh,
        indel_thresh=indel_thresh,
        match_thresh=match_thresh,
        high_gc_thresh=high_gc_thresh,
    )
    return new_class


# ---------------------------------------------------------------------------
# 1. Exact TreeSHAP Mathematical Verification
# ---------------------------------------------------------------------------


class TestExactTreeSHAP:
    def test_tree_shap_single_and_forest_match_brute_force_2m_oracle(self):
        rng = np.random.RandomState(42)
        X = rng.uniform(0.0, 1.0, size=(24, 4))
        # Nonlinear target encouraging repeated splits on features 0..3
        y_log = (
            12.0
            + 2.5 * np.sin(3.0 * X[:, 0])
            + 1.8 * (X[:, 1] ** 2)
            - 1.2 * X[:, 0] * X[:, 2]
            + 0.9 * np.where(X[:, 3] > 0.5, X[:, 1], -X[:, 2])
        )

        rf = RandomForestRegressor(
            n_estimators=12,
            max_depth=4,
            min_samples_leaf=1,
            random_state=42,
        )
        rf.fit(X, y_log)

        # Ensure repeated-feature paths are present so Algorithm 2 UNWIND is exercised
        assert any(_tree_has_repeated_feature_path(est.tree_) for est in rf.estimators_)

        # 1) Verify every single tree and sample against brute-force 2^M oracle
        max_single_diff = 0.0
        oracle_phi_forest = np.zeros_like(X, dtype=np.float64)
        oracle_base_sum = 0.0
        for est in rf.estimators_:
            tree_ = est.tree_
            tree_base = None
            for i in range(X.shape[0]):
                base_i, oracle_phi_i = _brute_force_tree_shap_single(tree_, X[i])
                fast_phi_i = s2_xai.tree_shap_single(tree_, X[i])
                diff = float(np.max(np.abs(fast_phi_i - oracle_phi_i)))
                if diff > max_single_diff:
                    max_single_diff = diff
                oracle_phi_forest[i] += oracle_phi_i
                tree_base = base_i
            assert tree_base is not None
            oracle_base_sum += tree_base

        assert max_single_diff < 1e-12, f"tree_shap_single diverged from 2^M oracle by {max_single_diff:.3e}"

        # 2) Verify tree_shap_forest against ensemble-averaged oracle
        oracle_base = oracle_base_sum / len(rf.estimators_)
        oracle_phi_forest /= len(rf.estimators_)

        base_val, phi_forest = s2_xai.tree_shap_forest(rf, X)
        forest_diff = float(np.max(np.abs(phi_forest - oracle_phi_forest)))
        assert abs(base_val - oracle_base) < 1e-12
        assert forest_diff < 1e-12, f"tree_shap_forest diverged from 2^M oracle by {forest_diff:.3e}"

    def test_efficiency_axiom_and_multiplicative_reconstruction(self, tmp_path, monkeypatch):
        loc_dir = _build_full_stage1_dir(tmp_path / "eff_run", monkeypatch)
        report = s2_xai.generate_xai_report(str(loc_dir))

        assert report["efficiency_audit"]["all_axioms_passed"] is True
        assert report["efficiency_audit"]["tree_shap_max_abs_err_log"] < 1e-10
        assert len(report["local_explanations"]) == len(DEFAULT_CHROM_SPECS)

        for entry in report["local_explanations"]:
            # Additive efficiency in log1p space: base_value_log + sum(phi_log) == pred_log
            base_log = entry["base_value_log"]
            pred_log = entry["pred_log"]
            shap_sum = sum(entry["shap_log"].values())
            assert abs((base_log + shap_sum) - pred_log) < 1e-10

            # Exact multiplicative factor identity & reconstruction in read-count space
            prod_mult = 1.0
            for feat in s2_xai.FEAT_COLS:
                mult = entry["multiplicative_factors"][feat]
                assert abs(mult - math.exp(entry["shap_log"][feat])) < 1e-12
                prod_mult *= mult

            reconstructed = math.exp(base_log) * prod_mult - 1.0
            expected = math.expm1(pred_log)
            rel_err = abs(reconstructed - expected) / max(abs(expected), 1.0)
            assert rel_err < 1e-10, (
                f"Multiplicative reconstruction relative error {rel_err:.3e} >= 1e-10 for {entry['chrom']}"
            )

    def test_dummy_feature_axiom_exact_zero_tree_and_coalition_shap(self, tmp_path):
        loc_dir = tmp_path / "dummy_feat"
        # Construct 12 synthetic chromosomes where feature 3 (mapped_ratio) is constant (0.995)
        rows = []
        for idx in range(1, 13):
            length_bp = idx * 18_000_000
            depth = 3.5 + 0.25 * idx
            breadth = 75.0 + 1.8 * idx
            mapped_reads = int(length_bp * depth / 100.0)
            rows.append((str(idx), length_bp, mapped_reads, math.log10(length_bp), depth, breadth, 0.995))

        _write_base_profile(loc_dir, rows)
        s2_rf_cost.train_and_predict(str(loc_dir))
        report = s2_xai.generate_xai_report(str(loc_dir))

        assert report["efficiency_audit"]["all_axioms_passed"] is True
        for entry in report["local_explanations"]:
            assert entry["shap_log"]["mapped_ratio"] == 0.0
            # Coalition SHAP in ~1e7-read space is zero up to IEEE-754 float64 ULP (~1e-8)
            assert abs(entry["shap_reads"]["mapped_ratio"]) < 1e-6
            assert entry["multiplicative_factors"]["mapped_ratio"] == 1.0

        dummy_global = next(g for g in report["global_importance"] if g["feature"] == "mapped_ratio")
        assert dummy_global["mean_abs_shap_log"] == 0.0
        assert dummy_global["mean_abs_shap_reads"] == 0.0
        assert dummy_global["mdi_importance"] == 0.0
        assert dummy_global["shap_log_share_pct"] == 0.0
        assert dummy_global["shap_reads_share_pct"] == 0.0

        # Also verify direct low-level tree_shap_forest & coalition_shap_reads when a
        # non-constant dummy feature is orthogonal to y and never split by any tree
        X = np.column_stack([
            np.linspace(0.0, 1.0, 16),
            np.sin(np.linspace(0.0, 6.0, 16)),
            np.cos(np.linspace(0.0, 6.0, 16)),
            (np.arange(16) % 2).astype(np.float64),  # non-constant, orthogonal to y
        ])
        y = np.where(X[:, 0] > 0.5, 10.0, 5.0)
        rf = RandomForestRegressor(n_estimators=8, max_depth=1, random_state=42, n_jobs=1)
        rf.fit(X, y)
        # Ensure feature 3 was never selected as a split feature in any tree
        assert all(3 not in set(est.tree_.feature.tolist()) for est in rf.estimators_)
        _, phi = s2_xai.tree_shap_forest(rf, X)
        assert np.all(phi[:, 3] == 0.0)
        _, _, phi_coal = s2_xai.coalition_shap_reads(rf, X)
        assert np.all(phi_coal[:, 3] == 0.0)


# ---------------------------------------------------------------------------
# 2. Exact 2^4 Interventional Coalition Shapley Verification
# ---------------------------------------------------------------------------


class TestCoalitionShapley:
    def test_coalition_shap_efficiency_and_independent_oracle(self):
        rng = np.random.RandomState(7)
        X = np.column_stack([
            rng.uniform(4.2, 8.4, size=8),
            rng.uniform(3.0, 8.0, size=8),
            rng.uniform(65.0, 99.0, size=8),
            rng.uniform(0.95, 0.999, size=8),
        ])
        y = np.round((10.0 ** (X[:, 0] - 2.0)) * X[:, 1] * (X[:, 2] / 100.0))

        pipe = Pipeline([
            ("scaler", MinMaxScaler()),
            (
                "rf",
                TransformedTargetRegressor(
                    regressor=RandomForestRegressor(
                        n_estimators=20,
                        max_depth=4,
                        min_samples_leaf=1,
                        random_state=42,
                    ),
                    func=np.log1p,
                    inverse_func=np.expm1,
                ),
            ),
        ])
        pipe.fit(X, y)

        base_reads, fit_reads, phi_reads = s2_xai.coalition_shap_reads(pipe, X)
        oracle_base, oracle_phi = _brute_force_coalition_shap_reads(pipe, X)

        # Exact parity with independent loop oracle
        assert abs(base_reads - oracle_base) < 1e-8
        assert float(np.max(np.abs(phi_reads - oracle_phi))) < 1e-6

        # Efficiency Axiom in raw read space: base_value_reads + sum(phi_reads) == model_fit_reads
        max_eff_err = float(np.max(np.abs((base_reads + np.sum(phi_reads, axis=1)) - fit_reads)))
        assert max_eff_err < 1e-5, f"Coalition SHAP efficiency error {max_eff_err:.3e} >= 1e-5"

        # Empty matrix guard
        e_base, e_fit, e_phi = s2_xai.coalition_shap_reads(pipe, np.zeros((0, 4)))
        assert e_base == 0.0
        assert e_fit.shape == (0,)
        assert e_phi.shape == (0, 4)

    def test_coalition_shap_efficiency_across_report(self, tmp_path, monkeypatch):
        loc_dir = _build_full_stage1_dir(tmp_path / "coal_run", monkeypatch)
        report = s2_xai.generate_xai_report(str(loc_dir))

        assert report["efficiency_audit"]["coalition_shap_max_abs_err_reads"] < 1e-5
        for entry in report["local_explanations"]:
            reconstructed = entry["base_value_reads"] + sum(entry["shap_reads"].values())
            assert abs(reconstructed - entry["model_fit_reads"]) < 1e-5


# ---------------------------------------------------------------------------
# 3. Global Importance, Uncertainty & Stage 1.2 -> 1.3 -> 1.4 Decision Traces
# ---------------------------------------------------------------------------


class TestGlobalImportanceUncertaintyAndTraces:
    def test_global_importance_shares_permutation_spearman_and_uncertainty(self, tmp_path, monkeypatch):
        loc_dir = _build_full_stage1_dir(tmp_path / "glob_run", monkeypatch)
        report = s2_xai.generate_xai_report(str(loc_dir))

        g_imp = report["global_importance"]
        assert len(g_imp) == len(s2_xai.FEAT_COLS)
        assert {g["feature"] for g in g_imp} == set(s2_xai.FEAT_COLS)

        # Sorted descending by mean_abs_shap_log
        mean_abs = [g["mean_abs_shap_log"] for g in g_imp]
        assert mean_abs == sorted(mean_abs, reverse=True)

        # Share percentages each sum to 100.0 (within 0.15 rounding tolerance)
        assert abs(sum(g["shap_log_share_pct"] for g in g_imp) - 100.0) <= 0.15
        assert abs(sum(g["shap_reads_share_pct"] for g in g_imp) - 100.0) <= 0.15
        assert abs(sum(g["mdi_share_pct"] for g in g_imp) - 100.0) <= 0.15

        for g in g_imp:
            assert math.isfinite(g["perm_importance_r2_drop"])
            assert math.isfinite(g["perm_importance_std"])
            assert g["perm_importance_std"] >= 0.0
            assert math.isfinite(g["spearman_corr"])
            assert -1.0 <= g["spearman_corr"] <= 1.0
            if g["spearman_corr"] > 0.1:
                assert g["direction"] == "positive"
            elif g["spearman_corr"] < -0.1:
                assert g["direction"] == "negative"
            else:
                assert g["direction"] == "mixed"

        # Pure-NumPy Spearman helper unit checks
        assert s2_xai.spearman_rank_corr([1, 2, 3, 4], [10, 20, 30, 40]) == pytest.approx(1.0)
        assert s2_xai.spearman_rank_corr([1, 2, 3, 4], [40, 30, 20, 10]) == pytest.approx(-1.0)
        assert s2_xai.spearman_rank_corr([5, 5, 5, 5], [1, 2, 3, 4]) == 0.0
        assert s2_xai.spearman_rank_corr([1], [1]) == 0.0

        # Ensemble uncertainty monotonicity across every chromosome
        for entry in report["local_explanations"]:
            u = entry["uncertainty"]
            for key in ("p10_reads", "median_reads", "p90_reads", "std_reads"):
                assert math.isfinite(u[key])
            assert 0.0 <= u["p10_reads"] <= u["median_reads"] <= u["p90_reads"]
            assert u["std_reads"] >= 0.0

    def test_decision_traces_match_partition_and_schedule_tsv(self, tmp_path, monkeypatch):
        loc_dir = _build_full_stage1_dir(tmp_path / "trace_run", monkeypatch, n_mappers=4)
        report = s2_xai.generate_xai_report(str(loc_dir))

        # Load ground-truth Stage 1.2, 1.3, 1.4 TSVs independently
        cost_map: Dict[str, Dict[str, Any]] = {}
        with open(loc_dir / "cost_pred.tsv", "r", encoding="utf-8") as fh:
            for row in csv.DictReader(fh, delimiter="\t"):
                cost_map[row["chrom"]] = {
                    "pred_cost_reads": int(row["pred_cost_reads"]),
                    "group": row["group"],
                }

        part_chrom_to_mapper: Dict[str, str] = {}
        with open(loc_dir / "partition.tsv", "r", encoding="utf-8") as fh:
            for row in csv.DictReader(fh, delimiter="\t"):
                for ch in [c.strip() for c in row["chromosomes"].split(",") if c.strip()]:
                    part_chrom_to_mapper[ch] = row["mapper_id"]

        sched_mapper_to_node: Dict[str, Dict[str, Any]] = {}
        with open(loc_dir / "schedule.tsv", "r", encoding="utf-8") as fh:
            for row in csv.DictReader(fh, delimiter="\t"):
                parts = row["partitions"].strip()
                if not parts or parts.upper() == "NONE":
                    continue
                for mid in [m.strip() for m in parts.split(",") if m.strip()]:
                    sched_mapper_to_node[mid] = {
                        "node": row["node"],
                        "speed_score": float(row["speed_score"]),
                        "est_time": float(row["est_time"]),
                    }

        local = report["local_explanations"]
        assert len(local) == len(DEFAULT_CHROM_SPECS)

        # Verify rank ordering and exact Stage 1.2 -> 1.3 -> 1.4 trace parity
        prev_pred = None
        for idx, entry in enumerate(local, start=1):
            ch = entry["chrom"]
            dt = entry["decision_trace"]

            assert dt["stage_1_2_rank"] == idx
            assert dt["stage_1_2_tier"] == cost_map[ch]["group"]
            assert entry["pred_cost_reads"] == cost_map[ch]["pred_cost_reads"]
            if prev_pred is not None:
                assert entry["pred_cost_reads"] <= prev_pred
            prev_pred = entry["pred_cost_reads"]

            expected_mapper = part_chrom_to_mapper[ch]
            assert dt["stage_1_3_mapper"] == expected_mapper
            assert dt["stage_1_3_bucket_load_before"] >= 0
            assert dt["stage_1_3_bucket_load_after"] >= dt["stage_1_3_bucket_load_before"]
            assert (
                dt["stage_1_3_bucket_load_after"] - dt["stage_1_3_bucket_load_before"]
                == entry["pred_cost_reads"]
            )
            assert dt["stage_1_3_margin_vs_next_bucket"] >= 0

            expected_sched = sched_mapper_to_node[expected_mapper]
            assert dt["stage_1_4_node"] == expected_sched["node"]
            assert dt["stage_1_4_speed_score"] == pytest.approx(expected_sched["speed_score"], abs=1e-3)
            assert dt["stage_1_4_est_time"] == pytest.approx(expected_sched["est_time"], abs=1e-2)
            assert isinstance(dt["stage_1_5_note"], str) and len(dt["stage_1_5_note"]) > 10
            assert expected_mapper in entry["rationale"]
            assert expected_sched["node"] in entry["rationale"]

            if ch == "MT":
                assert "mitochondrial" in dt["stage_1_5_note"].lower()
            elif ch == "X":
                assert "sex chromosome" in dt["stage_1_5_note"].lower()


# ---------------------------------------------------------------------------
# 4. Phase 3 (ContigClust) Rule-Margin & Counterfactual Verification
# ---------------------------------------------------------------------------


class TestPhase3ContigClustXAI:
    def test_all_seven_priority_classes_and_nearest_flip_counterfactuals(self):
        contigs = [
            # 0: UNCOVERED
            {
                "contig_id": "C0_UNCOV",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 1,
                "end": 5,
                "length_bp": 5,
                "mean_cov": 0.0,
                "mean_match_pct": 0.0,
                "mean_mismatch_pct": 0.0,
                "mean_indel_pct": 0.0,
                "mean_gc_pct": 50.0,
                "dominant_qual_bin": 3,
            },
            # 1: INDEL_ENRICHED (above threshold)
            {
                "contig_id": "C1_INDEL",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 6,
                "end": 15,
                "length_bp": 10,
                "mean_cov": 25.0,
                "mean_match_pct": 73.5,
                "mean_mismatch_pct": 5.0,
                "mean_indel_pct": 21.5,
                "mean_gc_pct": 45.0,
                "dominant_qual_bin": 3,
            },
            # 1b: INDEL_ENRICHED (right on threshold boundary 15.0)
            {
                "contig_id": "C1B_INDEL_EDGE",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 16,
                "end": 20,
                "length_bp": 5,
                "mean_cov": 20.0,
                "mean_match_pct": 83.0,
                "mean_mismatch_pct": 2.0,
                "mean_indel_pct": 15.0,
                "mean_gc_pct": 40.0,
                "dominant_qual_bin": 3,
            },
            # 2: VARIANT_MISMATCH_RICH
            {
                "contig_id": "C2_MISMATCH",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 21,
                "end": 35,
                "length_bp": 15,
                "mean_cov": 30.0,
                "mean_match_pct": 68.0,
                "mean_mismatch_pct": 28.0,
                "mean_indel_pct": 4.0,
                "mean_gc_pct": 48.0,
                "dominant_qual_bin": 3,
            },
            # 3: LOW_QUALITY_COMPLEX (qual_bin=1)
            {
                "contig_id": "C3_LOWQ1",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 36,
                "end": 45,
                "length_bp": 10,
                "mean_cov": 15.0,
                "mean_match_pct": 92.0,
                "mean_mismatch_pct": 5.0,
                "mean_indel_pct": 3.0,
                "mean_gc_pct": 42.0,
                "dominant_qual_bin": 1,
            },
            # 3b: LOW_QUALITY_COMPLEX (qual_bin=0, high GC underneath)
            {
                "contig_id": "C3B_LOWQ0",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 46,
                "end": 55,
                "length_bp": 10,
                "mean_cov": 12.0,
                "mean_match_pct": 94.0,
                "mean_mismatch_pct": 4.0,
                "mean_indel_pct": 2.0,
                "mean_gc_pct": 70.0,
                "dominant_qual_bin": 0,
            },
            # 4: HIGH_GC_CONSERVED (GC boundary closer -> CONSERVED_MATCH)
            {
                "contig_id": "C4_HIGHGC_A",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 56,
                "end": 70,
                "length_bp": 15,
                "mean_cov": 35.0,
                "mean_match_pct": 98.0,
                "mean_mismatch_pct": 2.0,
                "mean_indel_pct": 0.0,
                "mean_gc_pct": 64.0,
                "dominant_qual_bin": 3,
            },
            # 4b: HIGH_GC_CONSERVED (match boundary closer -> MIXED_FEATURE)
            {
                "contig_id": "C4_HIGHGC_B",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 71,
                "end": 85,
                "length_bp": 15,
                "mean_cov": 35.0,
                "mean_match_pct": 87.0,
                "mean_mismatch_pct": 11.0,
                "mean_indel_pct": 2.0,
                "mean_gc_pct": 90.0,
                "dominant_qual_bin": 3,
            },
            # 5: CONSERVED_MATCH (GC boundary closer -> HIGH_GC_CONSERVED)
            {
                "contig_id": "C5_CONS_A",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 86,
                "end": 95,
                "length_bp": 10,
                "mean_cov": 32.0,
                "mean_match_pct": 97.0,
                "mean_mismatch_pct": 3.0,
                "mean_indel_pct": 0.0,
                "mean_gc_pct": 56.0,
                "dominant_qual_bin": 3,
            },
            # 5b: CONSERVED_MATCH (match boundary closer -> MIXED_FEATURE)
            {
                "contig_id": "C5_CONS_B",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 96,
                "end": 105,
                "length_bp": 10,
                "mean_cov": 32.0,
                "mean_match_pct": 86.5,
                "mean_mismatch_pct": 12.0,
                "mean_indel_pct": 1.5,
                "mean_gc_pct": 35.0,
                "dominant_qual_bin": 3,
            },
            # 6: MIXED_FEATURE (match boundary -> CONSERVED_MATCH)
            {
                "contig_id": "C6_MIXED_A",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 106,
                "end": 115,
                "length_bp": 10,
                "mean_cov": 26.0,
                "mean_match_pct": 84.0,
                "mean_mismatch_pct": 6.0,
                "mean_indel_pct": 10.0,
                "mean_gc_pct": 40.0,
                "dominant_qual_bin": 3,
            },
            # 6b: MIXED_FEATURE (high GC -> raising match jumps to HIGH_GC_CONSERVED)
            {
                "contig_id": "C6_MIXED_B",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 116,
                "end": 125,
                "length_bp": 10,
                "mean_cov": 26.0,
                "mean_match_pct": 83.0,
                "mean_mismatch_pct": 15.0,
                "mean_indel_pct": 2.0,
                "mean_gc_pct": 75.0,
                "dominant_qual_bin": 3,
            },
            # 6c: MIXED_FEATURE (indel boundary -> INDEL_ENRICHED)
            {
                "contig_id": "C6_MIXED_C",
                "sample_id": "S1",
                "chrom": "chr1",
                "start": 126,
                "end": 135,
                "length_bp": 10,
                "mean_cov": 26.0,
                "mean_match_pct": 81.5,
                "mean_mismatch_pct": 5.0,
                "mean_indel_pct": 13.5,
                "mean_gc_pct": 35.0,
                "dominant_qual_bin": 3,
            },
        ]

        exps = s2_xai.explain_phase3_contigs(contigs)
        assert len(exps) == len(contigs)

        # All 7 priority classes covered
        observed_classes = {e["class_label"] for e in exps}
        assert observed_classes == set(s2_xai.PHASE3_PRIORITY_CLASSES)

        for e in exps:
            expected_rank = s2_xai.PHASE3_PRIORITY_CLASSES.index(e["class_label"])
            assert e["priority_rank"] == expected_rank
            assert len(e["rule_margins"]) == 5
            assert e["nearest_flip"]["target_class"] != e["class_label"]
            assert e["nearest_flip"]["target_class"] in s2_xai.PHASE3_PRIORITY_CLASSES

            # Verify applying nearest_flip delta with epsilon=0.01 actually flips to target_class
            flipped_class = _apply_nearest_flip_and_reclassify(e, epsilon=0.01)
            assert flipped_class == e["nearest_flip"]["target_class"], (
                f"{e['contig_id']} ({e['class_label']}): applying delta={e['nearest_flip']['delta']} "
                f"on {e['nearest_flip']['metric']} produced {flipped_class}, "
                f"expected {e['nearest_flip']['target_class']}"
            )

    def test_load_phase3_contigs_tsv_index_and_summary(self, tmp_path):
        # Generate real Phase 3 artifacts from a minimal 18-col Phase 1 TSV
        p1_tsv = tmp_path / "p1_bases.tsv"
        with open(p1_tsv, "w", encoding="utf-8", newline="\n") as fh:
            # 1..10: CONSERVED_MATCH (AT-rich)
            for pos in range(1, 11):
                fh.write(f"chr1\t{pos}\tS1\t20\t20\t0\t0\t0\t20\t0\t0\t0\t0\t0\t0\t20\t20\t0.0\n")
            # 11..25: HIGH_GC_CONSERVED (GC-rich)
            for pos in range(11, 26):
                fh.write(f"chr1\t{pos}\tS1\t30\t0\t0\t15\t15\t30\t0\t0\t0\t0\t0\t0\t30\t30\t100.0\n")
            # 26..35: VARIANT_MISMATCH_RICH
            for pos in range(26, 36):
                fh.write(f"chr1\t{pos}\tS1\t20\t20\t0\t0\t0\t12\t8\t0\t0\t0\t0\t0\t20\t20\t0.0\n")
            # 36..45: INDEL_ENRICHED
            for pos in range(36, 46):
                fh.write(f"chr1\t{pos}\tS1\t20\t15\t0\t0\t0\t15\t0\t5\t0\t0\t0\t0\t20\t20\t0.0\n")
            # 46..55: LOW_QUALITY_COMPLEX
            for pos in range(46, 56):
                fh.write(f"chr1\t{pos}\tS1\t10\t10\t0\t0\t0\t10\t0\t0\t0\t10\t0\t0\t0\t10\t0.0\n")

        p3_out = tmp_path / "p3_out"
        contigclust.run_contigclust_pipeline(
            [p1_tsv],
            p3_out,
            mismatch_thresh=22.0,
            indel_thresh=16.0,
            match_thresh=86.0,
            high_gc_thresh=62.0,
        )

        tsv_path = p3_out / "contigclust_contigs.tsv"
        idx_path = p3_out / "contigclust_index.json"
        sum_path = p3_out / "p3_contigclust_summary.json"
        assert tsv_path.exists() and idx_path.exists() and sum_path.exists()

        # 1) Load from TSV
        tsv_contigs, tsv_thresh = s2_xai.load_phase3_contigs(str(tsv_path))
        assert len(tsv_contigs) >= 5
        assert tsv_thresh["mismatch_thresh"] == 20.0
        tsv_exps = s2_xai.explain_phase3_contigs(tsv_contigs)
        for e in tsv_exps:
            assert _apply_nearest_flip_and_reclassify(e, epsilon=0.01) == e["nearest_flip"]["target_class"]

        # 2) Load from contigclust_index.json
        idx_contigs, _ = s2_xai.load_phase3_contigs(str(idx_path))
        assert len(idx_contigs) == len(tsv_contigs)
        assert {c["contig_id"] for c in idx_contigs} == {c["contig_id"] for c in tsv_contigs}
        idx_exps = s2_xai.explain_phase3_contigs(idx_contigs)
        for e in idx_exps:
            assert _apply_nearest_flip_and_reclassify(e, epsilon=0.01) == e["nearest_flip"]["target_class"]

        # 3) Load from p3_contigclust_summary.json (extracts longest_contig + custom parameters)
        sum_contigs, sum_thresh = s2_xai.load_phase3_contigs(str(sum_path))
        assert len(sum_contigs) == 1
        assert sum_thresh == {
            "mismatch_thresh": 22.0,
            "indel_thresh": 16.0,
            "match_thresh": 86.0,
            "high_gc_thresh": 62.0,
        }
        sum_exps = s2_xai.explain_phase3_contigs(sum_contigs, **sum_thresh)
        assert len(sum_exps) == 1
        assert (
            _apply_nearest_flip_and_reclassify(sum_exps[0], **sum_thresh, epsilon=0.01)
            == sum_exps[0]["nearest_flip"]["target_class"]
        )

        # Missing input raises FileNotFoundError
        with pytest.raises(FileNotFoundError):
            s2_xai.load_phase3_contigs(str(tmp_path / "does_not_exist.tsv"))


# ---------------------------------------------------------------------------
# 5. Edge Cases & Subprocess CLI Verification
# ---------------------------------------------------------------------------


class TestEdgeCasesAndCLI:
    def test_missing_rf_model_and_fallback_identity_graceful(self, tmp_path, monkeypatch):
        rows = [
            ("1", 200_000_000, 10_000_000, math.log10(200_000_000), 5.0, 95.0, 0.995),
            ("2", 150_000_000, 7_500_000, math.log10(150_000_000), 4.9, 94.0, 0.994),
            ("3", 50_000_000, 2_200_000, math.log10(50_000_000), 4.4, 88.0, 0.991),
            ("MT", 16_569, 400_000, math.log10(16_569), 950.0, 99.9, 0.999),
        ]

        # Case A: Explicit FallbackIdentity rf_info.json with missing rf_model.pkl
        fb_dir = tmp_path / "fallback_explicit"
        _write_base_profile(fb_dir, rows)
        with open(fb_dir / "rf_info.json", "w", encoding="utf-8") as fh:
            json.dump({"model": "FallbackIdentity", "n_estimators": 0, "n_samples": 4}, fh)

        report_fb = s2_xai.generate_xai_report(str(fb_dir))
        assert report_fb["model_summary"]["model"] == "FallbackIdentity"
        assert report_fb["model_summary"]["n_estimators"] == 0
        assert report_fb["efficiency_audit"]["all_axioms_passed"] is True
        assert json.dumps(report_fb, allow_nan=False)
        for entry in report_fb["local_explanations"]:
            assert all(v == 0.0 for v in entry["shap_log"].values())
            assert all(v == 0.0 for v in entry["shap_reads"].values())
            assert all(v == 1.0 for v in entry["multiplicative_factors"].values())
            assert entry["uncertainty"]["std_reads"] == 0.0
            assert "FallbackIdentity" in entry["rationale"]
        assert (fb_dir / "xai_report.json").exists()
        assert (fb_dir / "xai_shap_values.tsv").exists()

        # Case B: Missing rf_model.pkl + missing sklearn ImportError -> graceful FallbackIdentity
        no_sk_dir = tmp_path / "fallback_no_sklearn"
        _write_base_profile(no_sk_dir, rows)
        real_import = builtins.__import__

        def _block_sklearn(name, *args, **kwargs):
            if name == "sklearn" or name.startswith("sklearn."):
                raise ImportError("Simulated missing scikit-learn")
            return real_import(name, *args, **kwargs)

        monkeypatch.setattr(builtins, "__import__", _block_sklearn)
        report_no_sk = s2_xai.generate_xai_report(str(no_sk_dir))
        assert report_no_sk["model_summary"]["model"] == "FallbackIdentity"
        assert report_no_sk["efficiency_audit"]["all_axioms_passed"] is True
        assert json.dumps(report_no_sk, allow_nan=False)

        # Case C: Missing rf_model.pkl with sklearn restored -> auto-trains cleanly
        monkeypatch.setattr(builtins, "__import__", real_import)
        auto_dir = tmp_path / "auto_train"
        _write_base_profile(auto_dir, rows)
        report_auto = s2_xai.generate_xai_report(str(auto_dir))
        assert (auto_dir / "rf_model.pkl").exists()
        assert report_auto["model_summary"]["model"] == "RandomForestRegressor"
        assert report_auto["efficiency_audit"]["all_axioms_passed"] is True

    def test_single_chromosome_profile_no_nan_no_crash(self, tmp_path):
        loc_dir = tmp_path / "single_chrom"
        _write_base_profile(
            loc_dir,
            [("1", 249_250_621, 12_800_000, math.log10(249_250_621), 5.10, 91.5, 0.994)],
        )
        s2_rf_cost.train_and_predict(str(loc_dir))
        report = s2_xai.generate_xai_report(str(loc_dir))

        assert report["model_summary"]["n_samples"] == 1
        assert len(report["local_explanations"]) == 1
        assert report["efficiency_audit"]["all_axioms_passed"] is True
        # Strict JSON check guaranteeing zero NaN/Infinity anywhere in the entire report
        serialized = json.dumps(report, allow_nan=False)
        assert "NaN" not in serialized

        for g in report["global_importance"]:
            assert math.isfinite(g["perm_importance_r2_drop"])
            assert math.isfinite(g["perm_importance_std"])
            assert -1.0 <= g["spearman_corr"] <= 1.0

        u = report["local_explanations"][0]["uncertainty"]
        assert 0.0 <= u["p10_reads"] <= u["median_reads"] <= u["p90_reads"]

    def test_cli_subprocess_with_phase3_input_and_21col_tsv(self, tmp_path, monkeypatch):
        loc_dir = _build_full_stage1_dir(tmp_path / "cli_run", monkeypatch)

        p3_tsv = tmp_path / "phase3_sample.tsv"
        with open(p3_tsv, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(
                "contig_id\tsample_id\tchrom\tstart\tend\tlength_bp\tclass_label\t"
                "consensus_seq\tmean_cov\tmean_match_pct\tmean_mismatch_pct\t"
                "mean_indel_pct\tmean_gc_pct\tdominant_qual_bin\n"
            )
            fh.write("CC-1\tS1\tchr1\t1\t20\t20\tHIGH_GC_CONSERVED\t" + "G" * 20 + "\t32.0\t96.5\t3.5\t0.0\t85.0\t3\n")
            fh.write("CC-2\tS1\tchr1\t21\t30\t10\tINDEL_ENRICHED\t" + "A" * 10 + "\t24.0\t75.0\t5.0\t20.0\t30.0\t3\n")

        proc = subprocess.run(
            [
                sys.executable,
                str(S2_XAI_SCRIPT),
                str(loc_dir),
                "--phase3-input",
                str(p3_tsv),
            ],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0, f"s2_xai.py CLI failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"

        out_json = loc_dir / "xai_report.json"
        out_tsv = loc_dir / "xai_shap_values.tsv"
        assert out_json.exists()
        assert out_tsv.exists()

        report = json.loads(out_json.read_text(encoding="utf-8"))
        assert report["module"] == "genobalance_xai"
        assert report["efficiency_audit"]["all_axioms_passed"] is True
        assert len(report["local_explanations"]) == len(DEFAULT_CHROM_SPECS)
        assert len(report["phase3_explanations"]) == 2
        assert {p["class_label"] for p in report["phase3_explanations"]} == {
            "HIGH_GC_CONSERVED",
            "INDEL_ENRICHED",
        }

        # Verify exact 21-column TSV schema & row parity
        tsv_lines = out_tsv.read_text(encoding="utf-8").splitlines()
        assert len(tsv_lines) == 1 + len(DEFAULT_CHROM_SPECS)
        header = tsv_lines[0].split("\t")
        assert len(header) == 21
        assert header == s2_xai.TSV_COLUMNS

        for line, local_item in zip(tsv_lines[1:], report["local_explanations"]):
            cols = line.split("\t")
            assert len(cols) == 21
            assert cols[0] == local_item["chrom"]
            assert int(cols[1]) == local_item["mapped_reads"]
            assert int(cols[2]) == local_item["pred_cost_reads"]
            assert cols[4] == local_item["group"]
            assert cols[19] == local_item["decision_trace"]["stage_1_3_mapper"]
            assert cols[20] == local_item["decision_trace"]["stage_1_4_node"]

        # Also test custom --out-json and --out-tsv destinations
        custom_json = tmp_path / "custom" / "xai.json"
        custom_tsv = tmp_path / "custom" / "xai.tsv"
        proc2 = subprocess.run(
            [
                sys.executable,
                str(S2_XAI_SCRIPT),
                str(loc_dir),
                "--phase3-input",
                str(p3_tsv),
                "--out-json",
                str(custom_json),
                "--out-tsv",
                str(custom_tsv),
            ],
            capture_output=True,
            text=True,
        )
        assert proc2.returncode == 0, f"s2_xai.py custom out CLI failed:\n{proc2.stderr}"
        assert custom_json.exists() and custom_tsv.exists()
        assert len(custom_tsv.read_text(encoding="utf-8").splitlines()[0].split("\t")) == 21


# ---------------------------------------------------------------------------
# 6. Verified Dataset Integrity (data/xai_verified.json)
# ---------------------------------------------------------------------------


class TestVerifiedDatasetIntegrity:
    def test_xai_verified_json_schema_axioms_counts_and_branding(self):
        assert XAI_VERIFIED_PATH.exists(), f"Missing verified XAI dataset at {XAI_VERIFIED_PATH}"
        raw_text = XAI_VERIFIED_PATH.read_text(encoding="utf-8")
        data = json.loads(raw_text)

        # Branding & forbidden personal/external identifier guard
        lower_raw = raw_text.lower()
        forbidden_tokens = ("an" + "as", "arm" + "aan")
        for token in forbidden_tokens:
            assert token not in lower_raw, "Verified XAI dataset must not contain single-person branding"
        assert "genobalance" in data["title"].lower()
        assert "genobalance" in data["provenance"].lower()

        # Top-level schema & audit invariants
        assert data["schema_version"] == "1.0"
        assert data["module"] == "genobalance_xai"

        audit = data["efficiency_audit"]
        assert audit["all_axioms_passed"] is True
        assert audit["tree_shap_max_abs_err_log"] < 1e-9
        assert audit["coalition_shap_max_abs_err_reads"] < 1e-4

        # Dataset cardinality: 25 GRCh37 chromosomes + 13 Phase 3 contigs
        assert data["model_summary"]["n_samples"] == 25
        assert len(data["local_explanations"]) == 25
        assert len(data["phase3_explanations"]) == 13

        # Re-verify mathematical axioms on all 25 chromosomes
        for entry in data["local_explanations"]:
            assert abs((entry["base_value_log"] + sum(entry["shap_log"].values())) - entry["pred_log"]) < 1e-10
            prod_mult = 1.0
            for feat in s2_xai.FEAT_COLS:
                prod_mult *= entry["multiplicative_factors"][feat]
            reconstructed = math.exp(entry["base_value_log"]) * prod_mult - 1.0
            expected = math.expm1(entry["pred_log"])
            assert abs(reconstructed - expected) / max(abs(expected), 1.0) < 1e-10

            assert abs((entry["base_value_reads"] + sum(entry["shap_reads"].values())) - entry["model_fit_reads"]) < 1e-4

            u = entry["uncertainty"]
            assert 0.0 <= u["p10_reads"] <= u["median_reads"] <= u["p90_reads"]

            dt = entry["decision_trace"]
            assert dt["stage_1_3_mapper"]
            assert dt["stage_1_4_node"]
            assert dt["stage_1_3_bucket_load_after"] >= dt["stage_1_3_bucket_load_before"]

        # Re-verify global importance shares sum to 100.0
        g_imp = data["global_importance"]
        assert len(g_imp) == 4
        assert abs(sum(g["shap_log_share_pct"] for g in g_imp) - 100.0) <= 0.15
        assert abs(sum(g["shap_reads_share_pct"] for g in g_imp) - 100.0) <= 0.15
        assert abs(sum(g["mdi_share_pct"] for g in g_imp) - 100.0) <= 0.15
        for g in g_imp:
            assert math.isfinite(g["perm_importance_r2_drop"])
            assert -1.0 <= g["spearman_corr"] <= 1.0

        # Re-verify every Phase 3 contig's counterfactual flip actually crosses to target_class
        for p3 in data["phase3_explanations"]:
            assert p3["class_label"] in s2_xai.PHASE3_PRIORITY_CLASSES
            assert _apply_nearest_flip_and_reclassify(p3, epsilon=0.01) == p3["nearest_flip"]["target_class"]

#!/bin/bash
# ============================================================
#  p12.sh — Stage 1.2 Runner: Random Forest Cost Regressor & XAI
#  Logic  : src/s2_rf_cost.py, src/s2_xai.py
# ============================================================
set -euo pipefail
PHASE1_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

HDFS_P1="${HDFS_P1:-/genomic_output/phase1}"
LOC="${LOC:-$HOME/genomic_data/p1out}"

echo "=== Phase 1.2 : RF Cost Regressor & Explainable AI (XAI) ==="
date
mkdir -p "$LOC"

echo "[1/4] Pulling Stage 1.1 profiles from HDFS..."
hdfs dfs -get -f "$HDFS_P1/base_profile.tsv" "$LOC/base_profile.tsv"
hdfs dfs -get -f "$HDFS_P1/norm_profile.tsv" "$LOC/norm_profile.tsv" 2>/dev/null || true

if ! python3 -c "import sklearn" 2>/dev/null; then
  echo "Attempting to install scikit-learn via python3 -m pip (non-fatal)..."
  python3 -m pip install --quiet scikit-learn 2>/dev/null || \
    echo "WARNING: scikit-learn install skipped/failed (PEP 668 or offline); s2_rf_cost.py will use FallbackIdentity." >&2
fi

echo "[2/4] Training Random Forest & predicting costs (src/s2_rf_cost.py)..."
python3 "$PHASE1_DIR/src/s2_rf_cost.py" "$LOC"

echo "[3/4] Computing exact TreeSHAP & Coalition SHAP explanations (src/s2_xai.py)..."
python3 "$PHASE1_DIR/src/s2_xai.py" "$LOC"

echo "[4/4] Uploading Stage 1.2 & XAI outputs to HDFS..."
hdfs dfs -put -f "$LOC/cost_pred.tsv"   "$HDFS_P1/cost_pred.tsv"
hdfs dfs -put -f "$LOC/feat_import.tsv" "$HDFS_P1/feat_import.tsv"
hdfs dfs -put -f "$LOC/rf_info.json"    "$HDFS_P1/rf_info.json"
if [ -f "$LOC/rf_model.pkl" ]; then
  hdfs dfs -put -f "$LOC/rf_model.pkl" "$HDFS_P1/rf_model.pkl"
fi
if [ -f "$LOC/xai_report.json" ]; then
  hdfs dfs -put -f "$LOC/xai_report.json" "$HDFS_P1/xai_report.json"
fi
if [ -f "$LOC/xai_shap_values.tsv" ]; then
  hdfs dfs -put -f "$LOC/xai_shap_values.tsv" "$HDFS_P1/xai_shap_values.tsv"
fi
hdfs dfs -ls -h "$HDFS_P1/"
date

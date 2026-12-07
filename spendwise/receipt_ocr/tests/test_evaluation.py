"""Tests for CER/WER, field metrics, dataset splitting and the test-set guard.

Expected values are worked out by hand in the comments, not copied from program output.
"""
import json
import unicodedata

import pandas as pd
import pytest

import main as cli
from config.settings import DatasetPaths, SplitConfig
from src import dataset as ds
from src.evaluation import (align_items, cer, compare_receipt, compare_value, edit_ops, evaluate_records,
                            field_metrics, save_report, summarize, wer)


# --------------------------------------------------------------------------- CER / WER
def test_edit_ops_kitten_sitting():
    # k->s, e->i substitutions, +g insertion
    assert edit_ops("kitten", "sitting") == (2, 0, 1)


def test_cer_hand_computed():
    r = cer("kitten", "sitting")
    assert r["errors"] == 3 and r["ref_len"] == 6 and r["rate"] == pytest.approx(0.5)


def test_cer_zero_for_identical_and_one_for_empty_hypothesis():
    assert cer("Sữa tươi", "Sữa tươi")["rate"] == 0
    r = cer("abcd", "")
    assert (r["deletions"], r["rate"]) == (4, 1.0)


def test_cer_with_empty_reference_is_undefined_not_zero():
    r = cer("", "abc")
    assert r["rate"] is None and r["insertions"] == 3


def test_cer_counts_lost_diacritics_as_errors():
    # "Sữa" -> "Sua": ữ->u is one substitution over 3 characters
    r = cer("Sữa", "Sua")
    assert r["substitutions"] == 1 and r["rate"] == pytest.approx(1 / 3)


def test_cer_does_not_penalise_nfc_vs_nfd_encoding():
    nfd = unicodedata.normalize("NFD", "Tổng cộng thanh toán")
    assert cer("Tổng cộng thanh toán", nfd)["rate"] == 0


def test_cer_ignores_line_breaks_and_extra_spaces_only():
    assert cer(["Tổng cộng", "50.000"], "Tổng   cộng 50.000")["rate"] == 0
    assert cer("50.000", "50.001")["rate"] > 0  # a digit error is never normalised away


def test_wer_hand_computed():
    # ref 3 words, hyp replaces the middle one -> 1/3
    assert wer("a b c", "a x c")["rate"] == pytest.approx(1 / 3)
    # one deletion + one insertion over 4 words -> 2/4
    r = wer("tổng cộng thanh toán", "tổng thanh toán rồi")
    assert r["errors"] == 2 and r["rate"] == pytest.approx(0.5)


def test_wer_syllable_level_for_vietnamese():
    r = wer("sữa tươi không đường", "sữa tươi không đường")
    assert r["ref_len"] == 4 and r["rate"] == 0


# --------------------------------------------------------------------------- value comparison
def test_dates_equivalent_spellings_match():
    assert compare_value("receipt_date", "2026-11-20", "20/11/2026") == "correct"
    assert compare_value("receipt_date", "2026-11-20", "21/11/2026") == "incorrect"


def test_amounts_equivalent_formats_match_but_never_round():
    assert compare_value("total_amount", 15000, "15.000đ") == "correct"
    assert compare_value("total_amount", 15000, 15000.0) == "correct"
    assert compare_value("total_amount", 15000, 15001) == "incorrect"
    assert compare_value("total_amount", 150000, 15000) == "incorrect"  # lost a zero


def test_missing_vs_spurious_vs_nothing_to_score():
    assert compare_value("total_amount", 1000, None) == "missing"
    assert compare_value("total_amount", None, 1000) == "spurious"
    assert compare_value("total_amount", None, None) is None
    assert compare_value("receipt_date", None, "") is None


def test_discount_null_and_zero_mean_no_discount():
    assert compare_value("discount", 0, None) is None
    assert compare_value("discount", None, 0) is None
    assert compare_value("discount", 5000, None) == "missing"
    assert compare_value("discount", 0, 5000) == "spurious"


def test_merchant_case_insensitive_but_diacritic_sensitive():
    assert compare_value("merchant_name", "WinMart", "WINMART") == "correct"
    assert compare_value("merchant_name", "Siêu Thị Minh An", "Sieu Thi Minh An") == "incorrect"
    assert compare_value("merchant_name", "A  B", "A B") == "correct"


# --------------------------------------------------------------------------- item alignment
def item(n, q, u, t):
    return {"item_name": n, "quantity": q, "unit_price": u, "item_total": t}


def test_alignment_is_order_independent():
    labels = [item("Sữa tươi", 2, 15000, 30000), item("Bánh mì", 1, 22000, 22000)]
    preds = [item("Bánh mì", 1, 22000, 22000), item("Sữa tươi", 2, 15000, 30000)]
    out = compare_receipt({"items": labels}, {"items": preds})
    assert all(set(v) <= {"correct"} for v in out["outcomes"].values())
    assert out["items_exact"] is True
    pairs = align_items(labels, preds)
    assert (0, 1) in pairs and (1, 0) in pairs


def test_alignment_missing_and_spurious_items():
    labels = [item("Sữa tươi", 2, 15000, 30000), item("Bánh mì", 1, 22000, 22000)]
    preds = [item("Sữa tươi", 2, 15000, 30000), item("Kẹo", 1, 5000, 5000)]
    out = compare_receipt({"items": labels}, {"items": preds})["outcomes"]
    assert out["item_name"].count("correct") == 1
    assert out["item_name"].count("missing") == 1 and out["item_name"].count("spurious") == 1
    assert compare_receipt({"items": labels}, {"items": preds})["items_exact"] is False


def test_wrong_price_on_right_item_is_incorrect_not_missing():
    out = compare_receipt({"items": [item("Sữa tươi", 2, 15000, 30000)]},
                          {"items": [item("Sữa tươi", 2, 15000, 31000)]})["outcomes"]
    assert out["item_total"] == ["incorrect"] and out["item_name"] == ["correct"]


# --------------------------------------------------------------------------- aggregation
def test_field_metrics_hand_computed():
    # 3 correct, 1 incorrect, 1 missing, 1 spurious:
    #   precision = 3/(3+1+1) = 0.6 ; recall = 3/(3+1+1) = 0.6 ; F1 = 0.6 ; exact = 3/5
    per = [{"total_amount": ["correct"]}, {"total_amount": ["correct"]}, {"total_amount": ["correct"]},
           {"total_amount": ["incorrect"]}, {"total_amount": ["missing"]}, {"total_amount": ["spurious"]}]
    row = field_metrics(per).set_index("field").loc["total_amount"]
    assert (row["correct"], row["incorrect"], row["missing"], row["spurious"]) == (3, 1, 1, 1)
    assert row["precision"] == pytest.approx(0.6) and row["recall"] == pytest.approx(0.6)
    assert row["f1"] == pytest.approx(0.6) and row["exact_match_accuracy"] == pytest.approx(3 / 5)


def test_field_metrics_precision_differs_from_recall():
    # correct 3, incorrect 1, missing 1 (no spurious): P = 3/4, R = 3/5, F1 = 2*.75*.6/1.35
    per = [{"item_total": ["correct"] * 3 + ["incorrect", "missing"]}]
    row = field_metrics(per).set_index("field").loc["item_total"]
    assert row["precision"] == pytest.approx(0.75) and row["recall"] == pytest.approx(0.6)
    assert row["f1"] == pytest.approx(2 * 0.75 * 0.6 / 1.35)


def test_field_metrics_undefined_is_none_and_all_wrong_is_zero():
    tbl = field_metrics([{"discount": []}]).set_index("field")
    assert tbl.loc["discount", "f1"] is None or pd.isna(tbl.loc["discount", "f1"])
    tbl = field_metrics([{"total_amount": ["incorrect"]}]).set_index("field")
    assert tbl.loc["total_amount", "f1"] == 0.0


# --------------------------------------------------------------------------- evaluate_records
def make_records(n):
    return pd.DataFrame([{"image_id": f"r{i}", "image_path": f"/x/r{i}.png", "annotation_path": f"a{i}",
                          "merchant_group": f"g{i}", "annotation_problems": 0} for i in range(n)])


ANN = {"ground_truth_text": ["SIÊU THỊ A", "Tổng cộng 50.000"],
       "labels": {"merchant_name": "SIÊU THỊ A", "receipt_date": None, "total_amount": 50000, "discount": None,
                  "items": []}}


def test_failed_receipt_is_scored_as_empty_prediction_not_dropped():
    def process(path, image_id):
        if image_id == "r1":
            return {"meta": {"status": "error", "error": "boom", "processing_time_s": 0.1}}
        return {"merchant_name": "SIÊU THỊ A", "total_amount": 50000, "items": [],
                "ocr_text": "SIÊU THỊ A\nTổng cộng 50.000",
                "review": {"needs_review": False}, "meta": {"status": "ok", "processing_time_s": 2.0}}

    results = evaluate_records(make_records(2), process, lambda p: ANN)
    s = summarize(results)
    assert (s["n_evaluated"], s["n_successful"], s["n_failed"]) == (2, 1, 1)
    outcomes = field_metrics([r.comparison["outcomes"] for r in results]).set_index("field")
    assert outcomes.loc["total_amount", "correct"] == 1 and outcomes.loc["total_amount", "missing"] == 1
    assert results[1].cer["rate"] == 1.0  # empty text vs reference
    assert s["processing_time_s"]["mean"] == pytest.approx(2.0)  # failed receipt has no timing to average


def test_process_function_exception_does_not_abort_evaluation():
    def process(path, image_id):
        raise RuntimeError("engine crashed")

    results = evaluate_records(make_records(3), process, lambda p: ANN)
    assert len(results) == 3 and all(r.status == "error" for r in results)


def test_save_report_writes_valid_json_and_csv(tmp_path):
    results = evaluate_records(make_records(1), lambda p, i: {
        "merchant_name": "SIÊU THỊ A", "total_amount": 50000, "items": [], "ocr_text": "x",
        "review": {"needs_review": True}, "meta": {"status": "ok", "processing_time_s": 1.0}}, lambda p: ANN)
    summary = summarize(results)
    from src.evaluation import per_receipt_table
    paths = save_report(tmp_path, "t", summary, field_metrics([r.comparison["outcomes"] for r in results]),
                        per_receipt_table(results))
    data = json.loads(paths["summary"].read_text(encoding="utf-8"))
    assert "field_metrics" in data and data["n_evaluated"] == 1
    assert pd.read_csv(paths["fields"]).shape[0] == 8  # one row per evaluated field


# --------------------------------------------------------------------------- splitting
def records_with_groups(groups):
    rows = []
    for g, n in groups.items():
        for k in range(n):
            rows.append({"image_id": f"{g}_{k}", "merchant_group": g})
    return pd.DataFrame(rows)


def test_split_never_puts_a_merchant_group_in_two_splits():
    rec = records_with_groups({f"m{i}": 1 + (i % 4) for i in range(30)})
    sp = ds.make_splits(rec, SplitConfig(seed=1))
    assert sp.groupby("merchant_group")["split"].nunique().max() == 1
    assert ds.split_report(sp)["leakage_groups"] == []


def test_split_ratios_are_close_to_70_15_15_with_many_groups():
    rec = records_with_groups({f"m{i}": 2 for i in range(100)})  # 200 receipts
    counts = ds.make_splits(rec, SplitConfig(seed=7))["split"].value_counts(normalize=True)
    assert counts["development"] == pytest.approx(0.70, abs=0.05)
    assert counts["validation"] == pytest.approx(0.15, abs=0.05)
    assert counts["test"] == pytest.approx(0.15, abs=0.05)


def test_split_is_deterministic():
    rec = records_with_groups({f"m{i}": 1 + i % 3 for i in range(20)})
    a = ds.make_splits(rec, SplitConfig(seed=3)).sort_values("image_id").reset_index(drop=True)
    b = ds.make_splits(rec, SplitConfig(seed=3)).sort_values("image_id").reset_index(drop=True)
    assert a.equals(b)


def test_existing_assignments_are_frozen_when_new_receipts_arrive():
    rec1 = records_with_groups({f"m{i}": 2 for i in range(20)})
    first = ds.make_splits(rec1, SplitConfig(seed=5))
    rec2 = pd.concat([rec1, records_with_groups({f"new{i}": 2 for i in range(10)})], ignore_index=True)
    second = ds.make_splits(rec2, SplitConfig(seed=5), existing=first)
    old = first.set_index("image_id")["split"]
    assert (second.set_index("image_id").loc[old.index, "split"] == old).all(), "test set must not drift"


def test_new_receipt_from_known_group_inherits_its_split():
    first = ds.make_splits(records_with_groups({"a": 2, "b": 2, "c": 2, "d": 2}), SplitConfig())
    rec = records_with_groups({"a": 3, "b": 2, "c": 2, "d": 2})
    second = ds.make_splits(rec, SplitConfig(), existing=first).set_index("image_id")
    assert second.loc["a_2", "split"] == first.set_index("image_id").loc["a_0", "split"]


def test_empty_split_report_warns():
    sp = ds.make_splits(records_with_groups({"only": 3}), SplitConfig())
    rep = ds.split_report(sp)
    assert any("empty" in w for w in rep["warnings"])


def test_check_annotation_reports_problems():
    assert ds.check_annotation({"labels": {}})  # many missing keys + missing group
    ok = {"merchant_group": "g", "labels": {k: None for k in ds.LABEL_KEYS} | {"items": []}}
    assert ds.check_annotation(ok) == []


# --------------------------------------------------------------------------- test-set protection
class Args:
    def __init__(self, split, final=False, dataset="real", engine="paddle", preset="light"):
        self.split, self.final, self.dataset, self.engine, self.preset = split, final, dataset, engine, preset


def test_test_split_refused_without_final_flag():
    assert cli._guard_test_split(Args("test"), "abc") == 4
    assert cli._guard_test_split(Args("validation"), "abc") is None


def test_test_split_access_is_logged_and_repeat_use_warned(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cli, "REPORTS_DIR", tmp_path)
    assert cli._guard_test_split(Args("test", final=True), "h1") is None
    assert cli._guard_test_split(Args("test", final=True), "h2") is None
    out = capsys.readouterr().out
    assert "already evaluated 1 time" in out
    assert len((tmp_path / "test_set_access_log.jsonl").read_text().strip().splitlines()) == 2


def test_evaluating_real_dataset_without_data_produces_no_numbers(tmp_path, monkeypatch, capsys):
    empty = DatasetPaths("real", tmp_path / "img", tmp_path / "ann", tmp_path / "splits.csv")
    monkeypatch.setitem(cli.DATASETS, "real", empty)
    rc = cli.cmd_evaluate(Args("validation"))
    assert rc == 2 and "NO results were produced" in capsys.readouterr().out


def test_test_split_run_that_evaluates_nothing_is_not_logged_as_a_use(tmp_path, monkeypatch):
    """Regression: an empty/missing dataset with --final must not burn the 'single use' of the test set."""
    empty = DatasetPaths("real", tmp_path / "img", tmp_path / "ann", tmp_path / "splits.csv")
    monkeypatch.setitem(cli.DATASETS, "real", empty)
    monkeypatch.setattr(cli, "REPORTS_DIR", tmp_path / "reports")
    assert cli.cmd_evaluate(Args("test", final=True)) == 2
    assert not (tmp_path / "reports" / "test_set_access_log.jsonl").exists()


class StubEngine:
    """Stands in for PaddleOCREngine: loads fine, reads nothing, reports a chosen dictionary status."""
    name = "stub"

    def __init__(self, status="supported", missing=()):
        self._rep = {"status": status, "missing_chars": list(missing), "required_chars": 134, "rec_model": "stub_rec"}

    def _build(self): return self
    def vietnamese_report(self): return self._rep
    def recognize(self, image_bgr, image_id=None): return []
    def describe(self): return {"engine": self.name}


@pytest.fixture
def real_dataset(tmp_path, monkeypatch):
    from PIL import Image
    img_dir, ann_dir = tmp_path / "img", tmp_path / "ann"
    img_dir.mkdir(), ann_dir.mkdir()
    for k in range(2):
        Image.new("RGB", (400, 600), "white").save(img_dir / f"r{k}.png")
        (ann_dir / f"r{k}.json").write_text(json.dumps({
            "merchant_group": f"g{k}", "labels": {key: None for key in ds.LABEL_KEYS} | {"items": []}}), encoding="utf-8")
    paths = DatasetPaths("real", img_dir, ann_dir, tmp_path / "splits.csv")
    monkeypatch.setitem(cli.DATASETS, "real", paths)
    monkeypatch.setattr(cli, "REPORTS_DIR", tmp_path / "reports")
    monkeypatch.setattr(cli, "PREDICTIONS_DIR", tmp_path / "pred")
    monkeypatch.setattr(cli, "VISUALIZATIONS_DIR", tmp_path / "viz")
    ds.save_splits(pd.DataFrame({"image_id": ["r0", "r1"], "merchant_group": ["g0", "g1"], "split": ["test", "test"]}),
                   paths.splits_file)
    return tmp_path


def test_test_split_use_is_logged_once_data_is_evaluated(real_dataset, monkeypatch):
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: StubEngine())
    cli.cmd_evaluate(Args("test", final=True))
    log = (real_dataset / "reports" / "test_set_access_log.jsonl").read_text().strip().splitlines()
    assert len(log) == 1 and json.loads(log[0])["dataset"] == "real"


def test_engine_that_cannot_load_does_not_burn_the_test_set(real_dataset, monkeypatch):
    class Broken(StubEngine):
        def _build(self): raise RuntimeError("no weights")
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: Broken())
    assert cli.cmd_evaluate(Args("test", final=True)) == 1
    assert not (real_dataset / "reports" / "test_set_access_log.jsonl").exists()


def test_evaluation_refused_when_model_cannot_write_vietnamese(real_dataset, monkeypatch, capsys):
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: StubEngine("partial", "ạảấ"))
    assert cli.cmd_evaluate(Args("test", final=True)) == 5
    assert "REFUSED" in capsys.readouterr().out
    assert not (real_dataset / "reports" / "test_set_access_log.jsonl").exists()  # test set not touched
    assert not (real_dataset / "pred").exists()                                    # nothing measured


def test_partial_model_can_be_forced_and_report_is_tagged(real_dataset, monkeypatch):
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: StubEngine("partial", "ạảấ"))
    args = Args("validation")
    args.allow_partial_model = True
    ds.save_splits(pd.DataFrame({"image_id": ["r0", "r1"], "merchant_group": ["g0", "g1"],
                                 "split": ["validation", "validation"]}), cli.DATASETS["real"].splits_file)
    cli.cmd_evaluate(args)
    assert any("PARTIALMODEL" in p.name for p in (real_dataset / "pred").iterdir())

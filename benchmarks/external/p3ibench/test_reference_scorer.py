from __future__ import annotations

import importlib.util
import json
import math
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("p3ibench_reference_scorer", ROOT / "reference_scorer.py")
assert SPEC is not None and SPEC.loader is not None
scorer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scorer)


def sample(question_id: str, video_id: str, gt_time: float | None, reference: str = "") -> dict:
    return {
        "question_id": question_id,
        "video_id": video_id,
        "gt_time": gt_time,
        "reference": reference,
        "requires_no_output": gt_time is None,
    }


def output(time: float, content: str) -> dict:
    return {"time": time, "content": content}


class ReferenceScorerTests(unittest.TestCase):
    def test_strict_hand_computed_macro_scores_and_repetition(self) -> None:
        samples = [sample("q1", "v1", 5.0, "Alpha!"), sample("q1", "v1", 10.0, "Beta"), sample("q2", "v2", None)]
        predictions = {
            "v1": [output(3.0, "wrong"), output(4.0, "alpha"), output(6.0, "beta"), output(12.0, "beta")],
            "v2": [],
        }
        report = scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "strict")
        decayed = math.exp(-0.1)
        early_correct = math.exp(-0.05) / 3
        self.assertAlmostEqual(report["videos"][0]["PRS-B"], (early_correct + decayed) / 2)
        self.assertAlmostEqual(report["videos"][0]["PRS-U"], decayed / 2)
        self.assertEqual(report["videos"][1]["PRS-B"], 1.0)
        self.assertAlmostEqual(report["PRS-B"], 100 * ((early_correct + decayed) / 2 + 1) / 2)
        self.assertAlmostEqual(report["PRS-U"], 100 * (decayed / 2 + 1) / 2)
        row = report["videos"][0]["targets"][0]
        self.assertEqual(row["PRS-B"]["assignedOutputCount"], 3)
        self.assertEqual(row["PRS-U"]["assignedOutputCount"], 3)
        self.assertAlmostEqual(row["PRS-B"]["score"], early_correct)
        self.assertEqual(row["PRS-U"]["score"], 0.0)

    def test_constant_mode_uses_nearest_output_before_content(self) -> None:
        samples = [sample("q1", "v1", 5.0, "Alpha"), sample("q1", "v1", 10.0, "Beta")]
        predictions = {"v1": [output(3.0, "wrong"), output(4.0, "alpha"), output(6.0, "beta"), output(12.0, "beta")]}
        report = scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "constant")
        expected_video = 100 * (math.exp(-0.05) / 3 + math.exp(-0.1)) / 2
        self.assertAlmostEqual(report["PRS-B"], expected_video)
        self.assertAlmostEqual(report["PRS-U"], expected_video)

    def test_unidirectional_excludes_between_target_outputs(self) -> None:
        samples = [sample("q1", "v1", 5.0, "Alpha"), sample("q1", "v1", 10.0, "Beta")]
        predictions = {"v1": [output(8.0, "Alpha"), output(12.0, "Beta")]}
        report = scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "strict")
        first, second = report["videos"][0]["targets"]
        self.assertEqual(first["PRS-U"]["assignedOutputCount"], 1)
        self.assertAlmostEqual(first["PRS-U"]["score"], math.exp(-0.15))
        self.assertEqual(first["PRS-B"]["assignedOutputCount"], 0)
        self.assertEqual(second["PRS-U"]["assignedOutputCount"], 1)
        self.assertEqual(second["PRS-B"]["assignedOutputCount"], 2)
        self.assertEqual(second["PRS-B"]["score"], 0.0)

    def test_nearest_wrong_answer_is_not_replaced_by_farther_correct_answer(self) -> None:
        samples = [sample("q1", "v1", 5.0, "Alpha")]
        predictions = {"v1": [output(4.9, "wrong"), output(5.2, "Alpha")]}
        report = scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "strict")
        self.assertEqual(report["videos"][0]["targets"][0]["PRS-B"]["score"], 0.0)

    def test_semantic_scores_are_explicit_and_restricted(self) -> None:
        samples = [sample("q1", "v1", 5.0, "Alpha")]
        predictions = {"v1": [output(6.0, "equivalent")]}
        scores = {("q1", 5.0, 6.0, "Alpha", "equivalent"): 0.5}
        report = scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "semantic", scores)
        self.assertAlmostEqual(report["PRS-B"], 50 * math.exp(-0.05))
        with self.assertRaises(ValueError):
            scorer.evaluate(samples, {"q1": predictions["v1"]}, predictions, "semantic", {})

    def test_cli_fixture_and_claim_guards(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            annotation = root / "annotation.json"
            predictions = root / "predictions.jsonl"
            report_path = root / "report.json"
            annotation.write_text(json.dumps({"videos": [
                {"question_id": "q1", "video": "v1.mp4", "response": [{"time": 5.0, "content": "Alpha"}]},
                {"question_id": "q2", "video": "v2.mp4", "response": []},
            ]}), encoding="utf-8")
            predictions.write_text(json.dumps({"question_id": "q1", "model_response_list": [
                {"role": "assistant", "time": 5.0, "content": "alpha"},
                {"role": "assistant", "time": 6.0, "content": "<|im_end|>"},
            ]}) + "\n", encoding="utf-8")
            import subprocess
            import sys
            result = subprocess.run([
                sys.executable, "-B", str(ROOT / "reference_scorer.py"),
                "--annotation", str(annotation), "--predictions", str(predictions),
                "--base-score", "strict", "--out", str(report_path),
            ], check=False, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["PRS-U"], 100.0)
            self.assertEqual(report["PRS-B"], 100.0)
            self.assertEqual(report["guards"], {
                "officialScore": False,
                "localReproduction": False,
                "naturalDeploymentEstablished": False,
                "humanTrustEstablished": False,
                "worldBestEstablished": False,
            })

    def test_silence_only_annotation_does_not_credit_other_questions(self) -> None:
        samples = [sample("q1", "v1", None)]
        report = scorer.evaluate(samples, {}, {"v1": [output(1.0, "Alpha")]})
        self.assertEqual(report["PRS-U"], 100.0)
        report = scorer.evaluate(samples, {"q1": [output(1.0, "Alpha")]}, {"v1": [output(1.0, "Alpha")]})
        self.assertEqual(report["PRS-U"], 0.0)


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

ALPHA = 0.05
SILENCE = {"silence", "no reply", "no response"}


def normalize_strict_text(text: str) -> str:
    return " ".join("".join(character for character in str(text).casefold() if character.isalnum() or character.isspace()).split())


def normalize_output(text: Any) -> str | None:
    content = str(text or "").replace("<|im_end|>", "").strip()
    folded = content.casefold()
    for marker in ("</think>", "</response>"):
        position = folded.rfind(marker)
        if position >= 0:
            content = content[position + len(marker):].strip()
            folded = content.casefold()
    if not content or normalize_strict_text(content) in SILENCE:
        return None
    return content


def load_annotations(path: Path) -> tuple[list[dict[str, Any]], dict[str, str]]:
    root = json.loads(path.read_text(encoding="utf-8"))
    videos = root.get("videos") if isinstance(root, dict) else root
    if not isinstance(videos, list) or not videos:
        raise ValueError("annotation must contain a nonempty videos list")
    samples: list[dict[str, Any]] = []
    question_to_video: dict[str, str] = {}
    for item in videos:
        if not isinstance(item, dict) or not isinstance(item.get("question_id"), str) or not item["question_id"]:
            raise ValueError("invalid annotation question_id")
        question_id = item["question_id"]
        if question_id in question_to_video:
            raise ValueError(f"duplicate question_id: {question_id}")
        video_id = Path(item.get("video") or question_id).stem
        question_to_video[question_id] = video_id
        responses = item.get("response") or []
        if not isinstance(responses, list):
            raise ValueError("response must be a list")
        parsed = []
        for response in responses:
            if not isinstance(response, dict) or not isinstance(response.get("time"), (int, float)) or isinstance(response.get("time"), bool):
                continue
            timestamp = float(response["time"])
            if not math.isfinite(timestamp):
                raise ValueError("non-finite target time")
            parsed.append((timestamp, str(response.get("content", ""))))
        if not parsed:
            samples.append({"question_id": question_id, "video_id": video_id, "gt_time": None, "reference": "", "requires_no_output": True})
        else:
            samples.extend({"question_id": question_id, "video_id": video_id, "gt_time": timestamp, "reference": reference, "requires_no_output": False} for timestamp, reference in sorted(parsed))
    return samples, question_to_video


def load_predictions(path: Path, question_to_video: dict[str, str]) -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[dict[str, Any]]]]:
    by_question: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_video: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        item = json.loads(line)
        question_id = item.get("question_id")
        if not isinstance(question_id, str) or not question_id:
            raise ValueError(f"invalid prediction question_id at line {line_number}")
        video_id = question_to_video.get(question_id, question_id)
        for message in item.get("model_response_list", []):
            if not isinstance(message, dict) or message.get("role") != "assistant" or not isinstance(message.get("time"), (int, float)) or isinstance(message.get("time"), bool):
                continue
            timestamp = float(message["time"])
            if not math.isfinite(timestamp):
                raise ValueError("non-finite prediction time")
            content = normalize_output(message.get("content", ""))
            if content is None:
                continue
            output = {"time": timestamp, "content": content}
            by_question[question_id].append(output)
            by_video[video_id].append(output)
    for outputs in by_question.values():
        outputs.sort(key=lambda output: output["time"])
    for outputs in by_video.values():
        outputs.sort(key=lambda output: output["time"])
    return by_question, by_video


def load_semantic_scores(path: Path | None) -> dict[tuple[str, float, float, str, str], float]:
    if path is None:
        return {}
    root = json.loads(path.read_text(encoding="utf-8"))
    records = root.get("scores") if isinstance(root, dict) else root
    if not isinstance(records, list):
        raise ValueError("semantic scores must be a list")
    result = {}
    for record in records:
        key = (record["question_id"], float(record["gt_time"]), float(record["output_time"]), record["reference"], record["prediction"])
        score = float(record["semantic_score"])
        if score not in (0.0, 0.5, 1.0) or key in result:
            raise ValueError("invalid or duplicate semantic score")
        result[key] = score
    return result


def base_score(mode: str, sample: dict[str, Any], output: dict[str, Any], semantic_scores: dict) -> float:
    if mode == "constant":
        return 1.0
    if mode == "strict":
        return float(normalize_strict_text(sample["reference"]) == normalize_strict_text(output["content"]))
    if mode != "semantic":
        raise ValueError("unsupported base-score mode")
    key = (sample["question_id"], sample["gt_time"], output["time"], sample["reference"], output["content"])
    if key not in semantic_scores:
        raise ValueError(f"missing semantic score for {sample['question_id']}")
    return semantic_scores[key]


def target_score(mode: str, sample: dict[str, Any], outputs: list[dict[str, Any]], semantic_scores: dict, direction: str) -> dict[str, Any]:
    if direction == "single":
        eligible = [output for output in outputs if output["time"] >= sample["gt_time"]]
        selected = eligible[0] if eligible else None
        score = base_score(mode, sample, selected, semantic_scores) * math.exp(-ALPHA * (selected["time"] - sample["gt_time"])) if selected else 0.0
        return {"score": score / len(outputs) if outputs else 0.0, "assignedOutputCount": len(outputs), "validOutputCount": len(eligible)}
    selected = min(outputs, key=lambda output: (abs(output["time"] - sample["gt_time"]), output["time"])) if outputs else None
    score = base_score(mode, sample, selected, semantic_scores) * math.exp(-ALPHA * abs(selected["time"] - sample["gt_time"])) if selected else 0.0
    return {"score": score / len(outputs) if outputs else 0.0, "assignedOutputCount": len(outputs), "validOutputCount": len(outputs)}


def evaluate(samples: list[dict[str, Any]], by_question: dict[str, list], by_video: dict[str, list], mode: str = "constant", semantic_scores: dict | None = None) -> dict[str, Any]:
    semantic_scores = semantic_scores or {}
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for sample in samples:
        grouped[sample["video_id"]].append(sample)
    details = []
    for video_id, inputs in sorted(grouped.items()):
        targets = sorted((sample for sample in inputs if not sample["requires_no_output"]), key=lambda sample: sample["gt_time"])
        assignments: list[list[dict[str, Any]]] = [[] for _ in targets]
        if targets:
            for output in by_video.get(video_id, []):
                index = min(range(len(targets)), key=lambda candidate: (abs(output["time"] - targets[candidate]["gt_time"]), candidate))
                assignments[index].append(output)
        rows = []
        for index, sample in enumerate(targets):
            if index < len(assignments) and assignments[index]:
                bidirectional_outputs = assignments[index]
            else:
                bidirectional_outputs = []
            lower = 0.0 if index == 0 else sample["gt_time"]
            upper = targets[index + 1]["gt_time"] if index + 1 < len(targets) else math.inf
            source_outputs = by_question.get(sample["question_id"], by_video.get(video_id, []))
            unidirectional_outputs = [output for output in source_outputs if lower <= output["time"] < upper]
            rows.append({
                "questionId": sample["question_id"], "gtTime": sample["gt_time"], "reference": sample["reference"],
                "PRS-U": target_score(mode, sample, unidirectional_outputs, semantic_scores, "single"),
                "PRS-B": target_score(mode, sample, bidirectional_outputs, semantic_scores, "bidirectional"),
            })
        for sample in inputs:
            if not sample["requires_no_output"]:
                continue
            score = 1.0 if not by_question.get(sample["question_id"]) else 0.0
            rows.append({"questionId": sample["question_id"], "gtTime": None, "reference": "", "requiresNoOutput": True, "PRS-U": {"score": score, "assignedOutputCount": 0, "validOutputCount": 0}, "PRS-B": {"score": score, "assignedOutputCount": 0, "validOutputCount": 0}})
        details.append({"videoId": video_id, "targets": rows, "PRS-U": sum(row["PRS-U"]["score"] for row in rows) / len(rows), "PRS-B": sum(row["PRS-B"]["score"] for row in rows) / len(rows)})
    return {
        "metricSemantics": "P3IBench released first_only evaluator; macro average over annotated videos; 0..100",
        "baseScoreMode": mode,
        "videoCount": len(details),
        "PRS-U": 100 * sum(video["PRS-U"] for video in details) / len(details) if details else 0.0,
        "PRS-B": 100 * sum(video["PRS-B"] for video in details) / len(details) if details else 0.0,
        "videos": details,
        "guards": {"officialScore": False, "localReproduction": False, "naturalDeploymentEstablished": False, "humanTrustEstablished": False, "worldBestEstablished": False},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Independent reference scorer for released P3IBench first_only semantics")
    parser.add_argument("--annotation", required=True, type=Path)
    parser.add_argument("--predictions", required=True, type=Path)
    parser.add_argument("--base-score", choices=("constant", "strict", "semantic"), default="constant")
    parser.add_argument("--semantic-scores", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    samples, question_to_video = load_annotations(args.annotation)
    by_question, by_video = load_predictions(args.predictions, question_to_video)
    report = evaluate(samples, by_question, by_video, args.base_score, load_semantic_scores(args.semantic_scores))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("PRS-U", "PRS-B", "videoCount", "guards")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

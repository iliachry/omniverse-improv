#!/usr/bin/env python3
"""
Add spoken narration, captions and QA frames to the recorded Studio walkthrough.

Inputs (written by e2e/studio.spec.mjs):
    artifacts/walkthrough.webm   screen recording
    artifacts/narration.json     [{"t": ms_since_recording_start, "text": ...}]
Outputs (all in artifacts/):
    walkthrough.mp4              H.264 + AAC 128k, narration loudness-normalised to -14 LUFS
    walkthrough_compressed.mp4   1280px, AAC 96k, must be <= 20,000,000 bytes
    walkthrough.srt              one cue per narration line (<= 2 lines x 42 chars)
    ebu_r128_report.txt          ffmpeg ebur128 measurement of the final master
    frames/kf_NN.png             full-resolution keyframe at the middle of each cue

Speech is synthesised with macOS `say` (the only non-portable step).
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
V = os.path.join(ROOT, "artifacts")
COMPANION_LIMIT = 20_000_000


def run(*cmd: str) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stderr


def duration(path: str) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())


def srt_time(sec: float) -> str:
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def main() -> int:
    if shutil.which("say") is None:
        print("macOS `say` is required for narration", file=sys.stderr)
        return 1
    webm = os.path.join(V, "walkthrough.webm")
    lines = json.load(open(os.path.join(V, "narration.json"), encoding="utf-8"))
    video_len = duration(webm)

    with tempfile.TemporaryDirectory() as tmp:
        clips = []
        for i, line in enumerate(lines):
            wav = os.path.join(tmp, f"n{i:02d}.wav")
            subprocess.run(["say", "-r", "175", "-o", wav, "--data-format=LEI16@48000", line["text"]], check=True)
            clips.append((line["t"] / 1000.0, duration(wav), wav, line["text"]))

        # Captions: end each cue at the next cue's start (no overlaps), >= speech length when possible.
        cues = []
        for i, (start, dur, _, text) in enumerate(clips):
            nxt = clips[i + 1][0] if i + 1 < len(clips) else video_len
            end = min(max(start + dur + 0.3, start + 1.5), nxt - 0.05, video_len)
            wrapped = textwrap.wrap(text, width=42)[:2]
            cues.append((start, end, "\n".join(wrapped)))
        with open(os.path.join(V, "walkthrough.srt"), "w", encoding="utf-8") as fh:
            for n, (start, end, text) in enumerate(cues, 1):
                fh.write(f"{n}\n{srt_time(start)} --> {srt_time(end)}\n{text}\n\n")

        # Narration bed: each clip delayed to its timestamp, mixed, padded to the video length.
        inputs, labels, filters = [], [], []
        for i, (start, _, wav, _) in enumerate(clips):
            inputs += ["-i", wav]
            d = int(start * 1000)
            filters.append(f"[{i + 1}:a]adelay={d}|{d}[a{i}]")
            labels.append(f"[a{i}]")
        mix = (";".join(filters) + f";{''.join(labels)}amix=inputs={len(clips)}:normalize=0,"
               f"apad,atrim=0:{video_len:.3f},loudnorm=I=-14:TP=-1.5:LRA=7[aout]")

        master = os.path.join(V, "walkthrough.mp4")
        run("ffmpeg", "-y", "-loglevel", "error", "-i", webm, *inputs, "-filter_complex", mix,
            "-map", "0:v", "-map", "[aout]", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", master)

    companion = os.path.join(V, "walkthrough_compressed.mp4")
    run("ffmpeg", "-y", "-loglevel", "error", "-i", master, "-vf", "scale=1280:-2", "-c:v", "libx264", "-preset", "slow",
        "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", companion)
    size = os.path.getsize(companion)
    if size > COMPANION_LIMIT:
        print(f"companion is {size} bytes (> {COMPANION_LIMIT})", file=sys.stderr)
        return 1

    report = run("ffmpeg", "-hide_banner", "-nostats", "-i", master, "-filter_complex", "ebur128=peak=true", "-f", "null", "-")
    with open(os.path.join(V, "ebu_r128_report.txt"), "w", encoding="utf-8") as fh:
        fh.write(report[report.find("Summary:"):] if "Summary:" in report else report)

    frames = os.path.join(V, "frames")
    shutil.rmtree(frames, ignore_errors=True)
    os.makedirs(frames)
    for n, (start, end, _) in enumerate(cues, 1):
        run("ffmpeg", "-y", "-loglevel", "error", "-ss", f"{(start + end) / 2:.2f}", "-i", master, "-frames:v", "1",
            os.path.join(frames, f"kf_{n:02d}.png"))

    print(f"master {os.path.getsize(master)} B, companion {size} B, {len(cues)} cues, {len(cues)} keyframes")
    print(open(os.path.join(V, "ebu_r128_report.txt"), encoding="utf-8").read().strip())
    return 0


if __name__ == "__main__":
    sys.exit(main())

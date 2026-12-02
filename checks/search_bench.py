"""Compare warm project search on one corpus. Pass prebuilt release executables."""
import argparse
import ctypes
import json
import os
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

QUERY = "ChertSearchProbe"
FILE_COUNT = 640
EXPECTED = FILE_COUNT // 20


def make_corpus(root):
    line = '    if (signal.valid()) { report(signal); } // 更新控制器状态\n'.encode()
    body = line * (128 * 1024 // len(line))
    for number in range(FILE_COUNT):
        folder = root / f"module{number // 20:02}"
        folder.mkdir(exist_ok=True)
        prefix = (f"// {QUERY}\r\n" if number % 20 == 0 else "// module\r\n").encode()
        (folder / f"signal{number:03}.cpp").write_bytes(prefix + body)
    return sum(file.stat().st_size for file in root.rglob("*.cpp"))


def send(process, identifier, method, **values):
    request = dict(id=identifier, method=method, **values)
    process.stdin.write(json.dumps(request).encode() + b"\n")
    process.stdin.flush()


def read_response(process):
    data = process.stdout.readline()
    if not data:
        raise RuntimeError(f"Search service exited with {process.poll()}")
    result = json.loads(data)
    if "error" in result:
        raise RuntimeError(result["error"])
    return result


def peak_working_set(process):
    if os.name != "nt":
        return None
    from ctypes import wintypes
    class Counters(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in (
                "peak_ws", "current_ws", "peak_paged", "paged", "peak_nonpaged",
                "nonpaged", "pagefile", "peak_pagefile",
            )
        ]
    counters = Counters()
    counters.size = ctypes.sizeof(counters)
    if not ctypes.windll.kernel32.K32GetProcessMemoryInfo(
        wintypes.HANDLE(process._handle), ctypes.byref(counters), counters.size
    ):
        raise ctypes.WinError()
    return counters.peak_ws / (1024 * 1024)


def measure_core(executable, corpus, hits=EXPECTED, include_cancellation=True, *, query=QUERY, options=None):
    with subprocess.Popen([executable], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
        try:
            send(process, 1, "root", path=str(corpus))
            read_response(process)
            start = time.perf_counter()
            send(process, 2, "findContent", text=query, **(options or {}))
            first = None
            while True:
                message = read_response(process)
                now = time.perf_counter()
                if message.get("event") == "searchBatch":
                    if message["matches"] and first is None:
                        first = now
                    continue
                result = message["value"]
                if len(result["matches"]) != hits or result["truncated"] or result["skipped"]:
                    raise AssertionError("Unexpected match count, truncation, or skipped entry")
                end = now
                break
            peak = peak_working_set(process)
            cancel_ms = None
            if include_cancellation:
                send(process, 3, "findContent", text=query, **(options or {}))
                time.sleep(0.01)
                cancel = time.perf_counter()
                send(process, 4, "cancelSearch")
                while True:
                    message = read_response(process)
                    if message["id"] == 3 and "value" in message:
                        cancelled = message["value"]
                        if cancelled.get("cancelled", len(cancelled["matches"]) < hits):
                            cancel_ms = (time.perf_counter() - cancel) * 1000
                        break
            return {
                "first_ms": ((first or end) - start) * 1000,
                "total_ms": (end - start) * 1000,
                "peak_working_set_mib": peak,
                "cancel_ms": cancel_ms,
            }
        finally:
            process.stdin.close()


def measure_rg(executable, corpus):
    start = time.perf_counter()
    result = subprocess.run(
        [executable, "--fixed-strings", "--only-matching", "--no-heading", "--line-number",
         "--column", "--hidden", "--no-ignore", "--color", "never", "--", QUERY, str(corpus)],
        check=True, stdout=subprocess.PIPE,
    )
    end = time.perf_counter()
    if len(result.stdout.splitlines()) != EXPECTED:
        raise AssertionError("ripgrep returned a different match count")
    return {"total_ms_including_startup": (end - start) * 1000}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("core", type=Path)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--match-options", action="store_true", help="Compare R04 matching modes on the same files")
    parser.add_argument("--development", type=Path)
    parser.add_argument("--samples", type=int, default=5)
    args = parser.parse_args()
    if args.samples < 1:
        parser.error("samples must be positive")
    engines = {"current": (measure_core, args.core.resolve())}
    if args.development:
        engines["development"] = (measure_core, args.development.resolve())
    if args.baseline:
        engines["baseline"] = (measure_core, args.baseline.resolve())
    if shutil.which("rg"):
        engines["rg"] = (measure_rg, shutil.which("rg"))
    readings = {name: [] for name in engines}
    with tempfile.TemporaryDirectory(prefix="chert-search-bench-") as directory:
        corpus = Path(directory)
        size = make_corpus(corpus)
        for sample in range(args.samples + 1):
            order = list(engines.items())
            if sample % 2:
                order.reverse()
            for name, (measure, executable) in order:
                result = measure(executable, corpus)
                if sample:
                    readings[name].append(result)
        if args.match_options:
            executable = (args.development or args.core).resolve()
            scenarios = [
                ("literal_exact", QUERY, {"caseSensitive": True}),
                ("whole_word", QUERY.lower(), {"wholeWord": True}),
                ("regex", "chertsearchp[a-z]+", {"regex": True}),
            ]
            for sample in range(args.samples + 1):
                for name, query, options in scenarios[::(-1 if sample % 2 else 1)]:
                    result = measure_core(executable, corpus, query=query, options=options)
                    if sample:
                        readings.setdefault(name, []).append(result)
        large = corpus / "large"
        large.mkdir()
        with (large / "capture.log").open("wb") as log:
            log.write((QUERY + "\n").encode())
            chunk = b"x" * (1024 * 1024 - 1) + b"\n"
            for _ in range(128):
                log.write(chunk)
            log.write((QUERY + "\n").encode())
        for name in ("development", "current"):
            if name in engines:
                executable = engines[name][1]
                measure_core(executable, large, 2, False)
                readings[name + "_single_128_mib"] = [
                    measure_core(executable, large, 2, False) for _ in range(args.samples)
                ]
    medians = {
        name: {key: round(statistics.median(row[key] for row in rows if row[key] is not None), 2)
               for key in rows[0] if any(row[key] is not None for row in rows)}
        for name, rows in readings.items()
    }
    print(json.dumps({"files": FILE_COUNT, "bytes": size, "hits": EXPECTED,
                      "samples": args.samples, "medians": medians}, indent=2))


if __name__ == "__main__":
    main()

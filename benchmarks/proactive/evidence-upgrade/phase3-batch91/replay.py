"""Materialize the recording-time code while using the original frozen observations and receipts."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

here = Path(__file__).resolve().parent
repo = here.parents[3]
sha = lambda raw: hashlib.sha256(raw).hexdigest()


def stage(root):
    dest = root/here.relative_to(repo)
    dest.mkdir(parents=True)
    binding = (here/'binding.json').read_bytes()
    archive_path = here/'replay-sources.zip'
    assert sha(archive_path.read_bytes()) == '95654061f4c4aa2d913393d15ff678f19ba3bd2c5c6e4a1afca436a6b54303fe'
    with zipfile.ZipFile(archive_path) as archive:
        pins = json.loads(archive.read('supplement.json'))
        assert sha(binding) == pins['binding']
        registered = json.loads(binding)
        for file, want in {**registered, **pins['extra']}.items():
            source = (here/file).resolve()
            relative = source.relative_to(repo)
            if file.startswith('registries/') or file == 'inputs.json.gz':
                raw = source.read_bytes()
            else:
                raw = archive.read(relative.as_posix())
            assert sha(raw) == want, file
            target = root/relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
    (dest/'binding.json').write_bytes(binding)
    return dest


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['score', 'run', 'verify', 'mechanism'])
    parser.add_argument('--runs', type=Path, default=here/'runs')
    parser.add_argument('--out', type=Path, default=here/'results.json')
    parser.add_argument('--repeat', type=Path)
    parser.add_argument('--uninterrupted', action='store_true')
    args = parser.parse_args()
    tmp = repo/'.verifier-tmp'
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='paired-review-', dir=tmp) as folder:
        dest = stage(Path(folder))
        if args.mode == 'score':
            cmd = [sys.executable, '-B', 'score.py', '--runs', args.runs.resolve(), '--out', args.out.resolve()]
        elif args.mode == 'verify':
            if not args.repeat:
                parser.error('verify requires --repeat pointing to an uninterrupted run')
            cmd = [sys.executable, '-B', 'verify.py', args.repeat.resolve(), '--resumed', args.runs.resolve()]
        else:
            cmd = ['node', '--import', 'tsx', 'mechanism.mjs' if args.mode == 'mechanism' else 'run.mjs']
            if args.mode == 'run':
                cmd.append(args.runs.resolve())
                if args.uninterrupted:
                    cmd.append('--uninterrupted')
        subprocess.run(cmd, cwd=dest, check=True)

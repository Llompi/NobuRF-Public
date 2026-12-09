"""
Writes scripts/colab/fem_patch_colab.ipynb: a self-contained Colab notebook (no clone, no token) that
unpacks the NobuRF sources it needs from an embedded tar.gz, installs Node 22 and the Vulkan loader,
and runs the driven FEM on the patch with --gpu.

    python3 scripts/colab/pack_fem_notebook.py

The packed files are the committed versions at HEAD, so commit first.
"""
import base64
import json
import subprocess
from pathlib import Path

REPOSITORY = Path(__file__).parents[2]
PACKED = ["src", "package.json", "package-lock.json", "tsconfig.json", "scripts/noburf.ts", "scripts/colab/patch-peak.json"]


def packed_sources():
    tar = subprocess.run(["git", "archive", "--format=tar.gz", "HEAD", *PACKED], cwd=REPOSITORY, check=True, capture_output=True).stdout
    commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=REPOSITORY, check=True, capture_output=True, text=True).stdout.strip()
    return base64.b64encode(tar).decode(), commit


def main():
    payload, commit = packed_sources()
    cells = [
        ("markdown", f"# NobuRF driven 3D FEM on Colab: GPU probe and patch run\n\nSources packed from commit {commit}. Runtime: T4, High-RAM. Set `MODE` to `probe` (about 10 minutes) or `full` (about 2 hours). Writes `NobuRF/fem-colab-out/` and `NobuRF/fem-colab.log`."),
        ("code", "MODE = 'probe'  # 'probe' or 'full'"),
        ("code", "!nvidia-smi --query-gpu=name,memory.total --format=csv\n!free -g | head -2\n!nproc"),
        ("code", "%%bash\nset -e\n# Node 22 and the Vulkan loader (the WebGPU backend on Linux uses Vulkan).\ncurl -fsSL https://deb.nodesource.com/setup_22.x | bash - > /dev/null\napt-get install -y -qq nodejs libvulkan1 vulkan-tools > /dev/null\nnode --version\nls /usr/share/vulkan/icd.d /etc/vulkan/icd.d 2>/dev/null || true\nvulkaninfo --summary 2>&1 | grep -i -E 'deviceName|apiVersion' | head -5 || true"),
        ("code", f"import base64, io, os, subprocess, tarfile\nPACKED = '{payload}'\nos.makedirs('NobuRF', exist_ok=True)\ntarfile.open(fileobj=io.BytesIO(base64.b64decode(PACKED)), mode='r:gz').extractall('NobuRF')\nos.chdir('NobuRF')\nsubprocess.run(['npm', 'ci', '--silent'], check=True)"),
        ("code", "%%bash -s \"$MODE\"\nif [ \"$1\" = probe ]; then ARGS='--max-passes 1 --max-unknowns 300000'; else ARGS='--delta-s 0.004 --max-passes 8 --max-unknowns 2000000'; fi\nMEM=$(free -g | awk '/Mem:/ {print int($7*0.8)}')\necho \"mode $1, memory cap $MEM GB\"\n(time npm run -s noburf -- fem scripts/colab/patch-peak.json --out fem-colab-out $ARGS --memory-gb $MEM --gpu) 2>&1 | tee fem-colab.log"),
        ("code", "!cat fem-colab-out/fem_result.json; echo; cat fem-colab-out/s11.s1p"),
    ]
    notebook = {"nbformat": 4, "nbformat_minor": 5,
                "metadata": {"accelerator": "GPU", "colab": {"machine_shape": "hm", "gpuType": "T4"}, "kernelspec": {"name": "python3", "display_name": "Python 3"}},
                "cells": []}
    for kind, source in cells:
        cell = {"cell_type": kind, "metadata": {}, "source": source.splitlines(True)}
        if kind == "code":
            cell.update(outputs=[], execution_count=None)
        notebook["cells"].append(cell)
    out = REPOSITORY / "scripts/colab/fem_patch_colab.ipynb"
    out.write_text(json.dumps(notebook, indent=1))
    print(f"wrote {out} ({out.stat().st_size // 1024} KiB), sources from {commit}")


if __name__ == "__main__":
    main()

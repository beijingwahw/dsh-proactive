from pathlib import Path
import runpy

here = Path(__file__).resolve().parent
reader = runpy.run_path(str(here.parent / "phase3-batch80/collect.py"))
reader["collect"](here, "3e6a568ebaa78c95acff34cbef51d1796df64b704737eb78df9b147a5b04addd")

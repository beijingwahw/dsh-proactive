from pathlib import Path
import runpy

here = Path(__file__).resolve().parent
reader = runpy.run_path(str(here.parent / "phase3-batch80/collect.py"))
reader["collect"](here, "8ea28f5333df01ced0233a31b8b6ca7abc7448eeaa7e90f279b524ee964296f6")

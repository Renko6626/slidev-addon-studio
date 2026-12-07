"""Package exactly the resource layout expected by the Tauri host."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

exe, resources, output = map(Path, sys.argv[1:])
with ZipFile(output, "w", ZIP_DEFLATED, compresslevel=6) as archive:
    archive.write(exe, "Slidev Studio/Slidev Studio.exe")
    for file in sorted(resources.rglob("*")):
        if file.is_file():
            archive.write(file, f"Slidev Studio/studio/{file.relative_to(resources).as_posix()}")

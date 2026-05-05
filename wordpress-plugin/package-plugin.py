#!/usr/bin/env python3
"""
Erzeugt WordPress-ZIPs mit POSIX-Pfaden im Archiv:

1. fabets-usdz-mail-endpoint.zip
   Ordner fabets-usdz-mail-endpoint/ — Standard-Uebertrag (Plugin hochladen).

2. fabets-usdz-mail-endpoint-legacy-flat.zip
   Nur fabets-usdz-mail-endpoint.php an der Zip-Wurzel — wie fruehere
   Anleitung: Datei direkt unter wp-content/plugins/.

Beide verwenden denselben Quellinhalt unter fabets-usdz-mail-endpoint/fabets-usdz-mail-endpoint.php.
"""
from __future__ import annotations

import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PLUGIN_DIR = ROOT / "fabets-usdz-mail-endpoint"
PHP_FILE = PLUGIN_DIR / "fabets-usdz-mail-endpoint.php"
FOLDER_PREFIX = "fabets-usdz-mail-endpoint/"
FLAT_ENTRY = "fabets-usdz-mail-endpoint.php"


def zip_folder(zip_path: Path) -> None:
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(PLUGIN_DIR.rglob("*")):
            if f.is_file():
                rel = f.relative_to(PLUGIN_DIR).as_posix()
                z.write(f, FOLDER_PREFIX + rel)


def zip_legacy_flat(zip_path: Path) -> None:
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(PHP_FILE, FLAT_ENTRY)


def main() -> None:
    if not PHP_FILE.is_file():
        raise SystemExit(f"Missing plugin file: {PHP_FILE}")

    out_folder = ROOT / "fabets-usdz-mail-endpoint.zip"
    out_flat = ROOT / "fabets-usdz-mail-endpoint-legacy-flat.zip"
    zip_folder(out_folder)
    zip_legacy_flat(out_flat)
    print(f"Wrote {out_folder}")
    print(f"Wrote {out_flat}")


if __name__ == "__main__":
    main()

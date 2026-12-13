"""Build the RAG place catalog from the kiosk's navigation destinations."""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path


RAG_DIR = Path(__file__).resolve().parent
REPO_DIR = RAG_DIR.parent
DATABASE_PATH = RAG_DIR / "data" / "spatial" / "navika_places.db"
DATA_DIR = REPO_DIR / "frontend" / "public" / "data"

SOURCES = [
    (DATA_DIR / "MGeorge_nav" / f"floor_{floor:02d}_walkable_graph.json", "MGEORGE", "M. George Block")
    for floor in range(5)
] + [
    (DATA_DIR / "MGeorge_nav" / "site_graph.json", "site", "Outside (campus)")
] + [
    (DATA_DIR / "Ramanujan_nav" / f"floor_R{floor}_walkable_graph.json", f"R{floor}", "Ramanujan Block")
    for floor in range(7)
]


def _read_places():
    places = []
    indoor_buildings = set()
    for path, _, _ in SOURCES:
        if path.parent.name == "Ramanujan_nav" and path.name == "floor_R2_walkable_graph.json":
            # The site graph's approximate Ramanujan label is omitted by the
            # kiosk once the bridge-linked indoor destination is available.
            indoor_buildings.add("Ramanujan Block")
    for path, floor_key, building in SOURCES:
        if not path.is_file():
            raise FileNotFoundError(f"Navigation source is missing: {path}")
        data = json.loads(path.read_text(encoding="utf-8"))
        floor_name = data.get("floor_label") or data.get("floor_number")
        if floor_key == "site":
            floor_name = "Outside (campus)"
        elif floor_key == "MGEORGE":
            floor_key = str(data.get("floor_number"))
            floor_name = str(floor_name).split(" (")[0]
        else:
            floor_name = f"{floor_name} (Ramanujan)"

        for item in data.get("destinations", []):
            if item.get("in_use") is False or item.get("reachable") is False:
                continue
            if floor_key == "site" and item.get("name") in indoor_buildings:
                continue
            places.append({
                "place_id": item["id"],
                "name": item["name"],
                "category": item.get("category") or "facility",
                "building": building,
                "floor_key": floor_key,
                "floor_name": floor_name,
                "room_no": str(item.get("room_no") or item.get("pdf_no") or "") or None,
                "step_free": int(bool(item.get("step_free", False))),
            })
    return places


def _alias_targets(places):
    by_name = {" ".join(place["name"].casefold().split()): place["place_id"] for place in places}
    aliases = []

    def place_alias(alias, target_names):
        if isinstance(target_names, str):
            target_names = [target_names]
        for target_name in target_names:
            place_id = by_name.get(" ".join(target_name.casefold().split()))
            if place_id:
                aliases.append((alias.casefold(), place_id, None))

    place_alias("library", "Tagore Library")
    place_alias("admission", "Admission Cell")
    place_alias("principal", "Principal")
    place_alias("mechanical department", "Mechanical Engineering Department")
    place_alias("mechanical engineering", "Mechanical Engineering Department")

    # The RAG/NLU vocabulary often uses the college-facing name while the
    # navigation graph uses a room label from the floor-plan legend. These
    # aliases bridge those names to actual routable destination IDs. Keep
    # multiple targets where a department occupies more than one floor; the
    # chat then offers each routeable option instead of silently choosing one.
    entity_aliases = {
        "principal office": ["Principal"],
        "vice principal office": ["Vice Principal"],
        "admission office": ["Admission Cell"],
        "admissions office": ["Admission Cell"],
        "main library": ["Tagore Library"],
        "foss lab": ["Foss Lab (408)"],
        "free and open source lab": ["Foss Lab (408)"],
        "computer applications": ["Department of Computer Applications"],
        "mca": ["Department of Computer Applications"],
        "cse": ["Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)"],
        "computer science engineering": [
            "Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)",
        ],
        "computer science department": [
            "Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)",
        ],
        "computer science library": ["AIDS Dept.Library (511)"],
        "cse library": ["AIDS Dept.Library (511)"],
        "artificial intelligence and data science": [
            "Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)",
        ],
        "ai and data science": [
            "Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)",
        ],
        "ai&ds": [
            "Div. of CSE & AIDS Department (504)", "Div of CSE & AIDS Department (605)",
        ],
        "civil engineering": ["Civil Engineering Department"],
        "electronics and communication engineering": ["Electronics Engineering Department"],
        "ece": ["Electronics Engineering Department"],
        "basic science": ["Basic Science and Humanities Department"],
        "mechanical lab": [
            "Mechanical Engineering Lab II", "Mechanical Measurements Lab", "Mechanical Systems Lab",
        ],
        "cad lab": ["Computer Aided Design & Drafting Lab"],
        "physics": ["Physics Lab"],
        "chemistry": ["Chemistry Lab"],
        "exam cell": ["Exam Cell A", "Exam Cell B"],
        "examination cell": ["Exam Cell A", "Exam Cell B"],
        "administrative office": ["Administrative Office"],
        "visweswaraya hall": ["Visvesvaraya Hall"],
        "visvesvaraya hall": ["Visvesvaraya Hall"],
        "iedc": ["IEDC MITS"],
        "excel hall": ["ExCEL Hall"],
        "auditorium": ["Vikram Sarabhai Auditorium"],
        "hostel": ["Hostel Block", "Ladies Hostel"],
        "boys hostel": ["Hostel Block"],
        "sports complex": ["Basketball Court (Michael Jordan Arena)", "Volleyball Court (Jimmi George Arena)"],
        "basketball court": ["Basketball Court (Michael Jordan Arena)"],
        "volleyball court": ["Volleyball Court (Jimmi George Arena)"],
        "cafeteria": ["Canteen"],
        "cafe": ["Canteen"],
    }
    for alias, target_names in entity_aliases.items():
        place_alias(alias, target_names)

    for alias in ("toilet", "toilets", "nearest toilet", "washroom", "restroom", "bathroom"):
        aliases.append((alias, None, "toilet"))
    for alias in ("lift", "elevator"):
        aliases.append((alias, None, "lift"))
    for alias in ("stair", "stairs", "staircase"):
        aliases.append((alias, None, "stairs"))

    # Keep this builder independent of interaction/nlu.py: importing the
    # NLU stack loads the language-model dependencies and can make this
    # small, deterministic catalog build stall on kiosk deployments.
    # These shorter forms are useful in natural questions but deliberately
    # map only to destinations that exist in the current routable catalog.
    place_alias("mech", "Mechanical Engineering Department")
    place_alias("mechanical", "Mechanical Engineering Department")
    place_alias("vice principal", "Vice Principal")
    place_alias("placement cell", "Placement Cell")

    return sorted(set(aliases))


def build_place_index(database_path: Path = DATABASE_PATH) -> int:
    places = _read_places()
    database_path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(prefix=f".{database_path.name}.", suffix=".tmp", dir=database_path.parent)
    os.close(fd)
    temporary_path = Path(temporary_name)
    try:
        with closing(sqlite3.connect(temporary_path)) as connection:
            connection.executescript("""
            CREATE TABLE places (
                place_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                building TEXT NOT NULL,
                floor_key TEXT NOT NULL,
                floor_name TEXT NOT NULL,
                room_no TEXT,
                step_free INTEGER NOT NULL
            );
            CREATE TABLE aliases (
                alias TEXT NOT NULL,
                place_id TEXT,
                category TEXT
            );
            CREATE INDEX aliases_alias_idx ON aliases(alias);
            CREATE INDEX places_room_no_idx ON places(room_no);
            """)
            connection.executemany(
                "INSERT INTO places VALUES (:place_id, :name, :category, :building, :floor_key, :floor_name, :room_no, :step_free)",
                places,
            )
            connection.executemany("INSERT INTO aliases VALUES (?, ?, ?)", _alias_targets(places))
            connection.commit()
        os.replace(temporary_path, database_path)
    finally:
        temporary_path.unlink(missing_ok=True)
    return len(places)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DATABASE_PATH)
    args = parser.parse_args()
    count = build_place_index(args.database)
    print(f"Built {args.database} with {count} routable place records.")

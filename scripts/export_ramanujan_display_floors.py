#!/usr/bin/env python3
"""Export Ramanujan Ground–Third geometry for display in kiosk route scenes.

This reads the standalone viewer's authoritative floor data and writes a
display-only asset. These floors are intentionally not added to the route graph.
Run after build_ramanujan_nav_graph.py if the bridge placement changes.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "ramanujan-viewer/public/data"
NAV = ROOT / "frontend/public/data/Ramanujan_nav"
OUTPUT = NAV / "display_floors.json"

# Kept aligned with stackedFloorConfig.ts and build_ramanujan_nav_graph.py.
OFFSETS = {
    "G": (-2.223, 0.318), "1": (-2.223, 0.318),
    "2": (-2.223, 0.318), "3": (-2.24, 0.31),
}
BRIDGE_MG_DOOR = (-61.9, 9.1)
BRIDGE_LENGTH_M = 15.0
BRIDGE_RAMANUJAN_DOOR_DXF = (93.1, 27.4)


def read_json(path):
    return json.loads(path.read_text())


def main():
    building = read_json(NAV / "building.json")
    shift_x, shift_y = building["placement"]["multifloor_dxf_shift_m"]
    bridge_frame = (BRIDGE_RAMANUJAN_DOOR_DXF[0] + shift_x,
                    BRIDGE_RAMANUJAN_DOOR_DXF[1] + shift_y)
    far_end = (BRIDGE_MG_DOOR[0] - BRIDGE_LENGTH_M, BRIDGE_MG_DOOR[1])

    def to_mgeorge(x, y):
        dx, dy = x - bridge_frame[0], y - bridge_frame[1]
        return [round(far_end[0] - dy, 3), round(far_end[1] + dx, 3)]

    slab_data = read_json(SOURCE / "floor_slab_footprints.json")
    slabs = {item["floor"]: item["boundary_cad_xy"] for item in slab_data["floors"]}
    floors = []
    for floor_id, (offset_x, offset_z) in OFFSETS.items():
        folder = SOURCE / ("Ramanujan_FG" if floor_id == "G" else f"Ramanujan_F{floor_id}")
        wall_data = read_json(folder / "walls.json")
        semantics = read_json(folder / "semantics.json")
        min_x = min(min(wall["x1"], wall["x2"]) for wall in wall_data["walls"])
        min_y = min(min(wall["y1"], wall["y2"]) for wall in wall_data["walls"])

        def to_shared(x, y):
            return (x - min_x + offset_x, y - min_y - offset_z)

        def convert_point(x, y):
            return to_mgeorge(*to_shared(x, y))

        segments = []
        for wall in wall_data["walls"]:
            a, b = convert_point(wall["x1"], wall["y1"]), convert_point(wall["x2"], wall["y2"])
            segments.append([*a, *b])

        labels = []
        for place in semantics["places"]:
            x = place.get("labelCadX") if place.get("labelCadX") is not None else place["cadX"]
            y = place.get("labelCadY") if place.get("labelCadY") is not None else place["cadY"]
            labels.append({"id": place["id"], "name": place["name"], "category": place["type"], "xy": convert_point(x, y)})

        floors.append({
            "floor_number": f"R{0 if floor_id == 'G' else floor_id}",
            "level": 0 if floor_id == "G" else int(floor_id),
            "name": "Ground Floor" if floor_id == "G" else ("First Floor" if floor_id == "1" else ("Second Floor" if floor_id == "2" else "Third Floor")),
            "stack_level": 1 if floor_id == "G" else int(floor_id) + 1,
            "display_only": True,
            "segments": segments,
            "slab_polygon": [convert_point(x, y) for x, y in slabs[floor_id]],
            "labels": labels,
        })

    OUTPUT.write_text(json.dumps({
        "building": "Ramanujan Block",
        "review_status": "display-only from authoritative Ramanujan viewer data; floor placement follows bridge alignment",
        "floors": floors,
    }, separators=(",", ":")))
    print(f"Wrote {OUTPUT} with display-only floors {', '.join(f['floor_number'] for f in floors)}")


if __name__ == "__main__":
    main()

"""Regression checks for chat-to-navigation destination matching."""
import tempfile
import unittest
from pathlib import Path

from build_place_index import build_place_index
from place_lookup import find_places


class PlaceLookupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.database = Path(cls.temp_dir.name) / "places.db"
        build_place_index(cls.database)

    @classmethod
    def tearDownClass(cls):
        cls.temp_dir.cleanup()

    def lookup(self, question):
        return find_places(question, self.database)

    def test_office_aliases_resolve_to_room_ids(self):
        principal = self.lookup("Where is the principal office?")
        vice_principal = self.lookup("How do I get to the vice principal office?")
        self.assertEqual([place["place_id"] for place in principal], ["mg2_pdf26"])
        self.assertEqual([place["place_id"] for place in vice_principal], ["mg2_pdf24"])

    def test_department_aliases_return_all_supported_floors(self):
        places = self.lookup("Where is the CSE department?")
        self.assertEqual(
            {place["place_id"] for place in places},
            {"rb4_room_504", "rb5_room_605"},
        )

    def test_common_campus_locations_get_routeable_matches(self):
        cases = {
            "where is the auditorium": {"site_05"},
            "where is the canteen": {"site_03"},
            "where is the cafe": {"site_03"},
            "where is IEDC": {"mg4_pdf03"},
            "where is the hostel": {"site_01", "site_04"},
            "where is the nearest toilet": {"nearest-toilet"},
            "where is the CAD lab": {"mg2_pdf03"},
        }
        for question, expected_ids in cases.items():
            with self.subTest(question=question):
                self.assertEqual({place["place_id"] for place in self.lookup(question)}, expected_ids)

    def test_specific_place_name_beats_generic_library_alias(self):
        places = self.lookup("Where is AIDS Dept.Library (511)?")
        self.assertEqual([place["place_id"] for place in places], ["rb4_room_511"])

    def test_ramanujan_foss_lab_connects_to_its_route_destination(self):
        places = self.lookup("How do I get to the FOSS Lab?")
        self.assertEqual([place["place_id"] for place in places], ["rb3_room_408"])
        self.assertEqual(places[0]["floor_name"], "Third Floor (Ramanujan)")

    def test_unmapped_cidrie_does_not_claim_a_verified_route(self):
        self.assertEqual(self.lookup("Where is CIDRIE?"), [])


if __name__ == "__main__":
    unittest.main()

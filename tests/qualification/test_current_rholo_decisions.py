"""Offline guards: refusal must precede any binary or socket use."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "qualification", Path(__file__).with_name("current-rholo-decisions.py"))
qualification = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qualification)


class IsolationGuardTest(unittest.TestCase):
    def refuse(self, responses, message):
        report = {}
        # No valid binary argument exists; touching it would fail this test.
        with patch.object(qualification.subprocess, "check_output", side_effect=responses), \
             patch.object(qualification.subprocess, "Popen") as boot:
            with self.assertRaisesRegex(AssertionError, message):
                qualification.qualify(SimpleNamespace(), report)
            boot.assert_not_called()
        self.assertNotIn("loopbackOnly", report)
        self.assertEqual(report["phase"], "isolation")

    def test_non_loopback_link_refused(self):
        self.refuse(["1: lo: UP\n2: eth0: UP\n"], "only loopback")

    def test_ipv4_default_route_refused(self):
        self.refuse(["1: lo: UP\n", "default via 192.0.2.1\n"], "external route")

    def test_ipv6_default_route_refused(self):
        self.refuse(["1: lo: UP\n", "", "default via 2001:db8::1\n"], "IPv6 route")


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Disposable current-runtime receipt qualification, with loopback only.

No external nodes, faucet, production pin, or production keys. The existing
candidate CLI runs unchanged; only the two acknowledgement deliveries are
interrupted after the original POST reaches the private node.
"""
import argparse
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time

NETWORK = "rhogov-decision-current-ci"
PORT = 40403
READS = re.compile(r"/api/(?:status|v1/shards|blocks/[0-9]+(?:/[0-9]+)?|is-finalized/[a-f0-9]+|v1/(?:deploy-status|deploy-settlement)/[a-f0-9]+)$")
EXPLORE = {"/api/explore-deploy", "/api/explore-deploy-by-block-hash"}
SIGNATURE = re.compile(r"[a-f0-9]{16,200}")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def request(path, method="GET", body=None):
    connection = http.client.HTTPConnection("127.0.0.1", PORT, timeout=70)
    try:
        connection.request(method, path, body, {"Content-Type": "application/json"})
        response = connection.getresponse()
        data = response.read(2_000_001)
        require(len(data) <= 2_000_000, "oversized response")
        return response.status, response.getheader("Content-Type", "application/json"), data
    finally:
        connection.close()


def get(path):
    status, _, data = request(path)
    require(status == 200, f"GET {path}: HTTP {status}")
    return json.loads(data)


def qualify(args, report):
    report["phase"] = "isolation"
    # Fail before boot or any socket if kernel isolation was not established.
    links = subprocess.check_output(["ip", "-o", "link", "show"], text=True).splitlines()
    require(len(links) == 1 and re.match(r"^\d+: lo:", links[0]), "expected only loopback interface")
    require(not subprocess.check_output(["ip", "route", "show", "default"], text=True).strip(),
            "unexpected external route")
    require(not subprocess.check_output(["ip", "-6", "route", "show", "default"], text=True).strip(),
            "unexpected external IPv6 route")
    report["loopbackOnly"] = True
    report["phase"] = "binary-identity"
    require(hashlib.sha256(args.binary.read_bytes()).hexdigest() == args.binary_sha256,
            "runtime binary digest mismatch")
    with tempfile.TemporaryDirectory(prefix="rhogov-decisions-current-") as work:
        root = Path(work)
        home = root / "home"
        home.mkdir()
        base_env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(home)}
        version = subprocess.check_output([str(args.binary), "--version"], env=base_env, text=True).strip()
        require(version == f"rnode 0.1.0 ({args.runtime_commit})", "runtime revision mismatch")
        report["runtimeVersion"] = version
        fixture = args.fixture / "scripts/localnet"
        keys = dict(line.split("=", 1) for line in (fixture / "pk.txt").read_text().splitlines()
                    if "=" in line and line.split("=", 1)[0] in ("validator", "deployer"))
        require(all(re.fullmatch(r"[a-fA-F0-9]{64}", keys.get(k, "")) for k in ("validator", "deployer")),
                "invalid public devnet fixture")
        validator = root / "validator.key"
        validator.write_text(keys["validator"] + "\n")
        validator.chmod(0o600)
        pin = root / "pin.json"
        receipt = root / "receipt.json"
        lock = Path(str(receipt) + ".lock")
        node_log = root / "private-node.log"
        node_args = [str(args.binary), "run", "-s", "--dev-mode", "--autopropose", "--no-upnp",
            "--network-id", NETWORK, "--host", "127.0.0.1", "--api-host", "127.0.0.1",
            "--data-dir", str(root / "node"), "--bonds-file", str(fixture / "bonds.txt"),
            "--wallets-file", str(fixture / "wallet.txt"), "--validator-private-key-path", str(validator)]
        child = None
        posts = []
        errors = []
        report["signedPosts"] = posts
        report["proxyErrors"] = errors
        active = {"child": None, "interrupt": None}
        report["phase"] = "node-startup"
        with node_log.open("wb") as log:
            node = subprocess.Popen(node_args, env=base_env, stdout=log, stderr=log)
            try:
                for _ in range(80):
                    require(node.poll() is None, "current node exited before readiness")
                    try:
                        status = get("/api/status")
                        if status.get("networkId") == NETWORK and status.get("syncPhase") == "running":
                            break
                    except (OSError, AssertionError, json.JSONDecodeError):
                        pass
                    time.sleep(2)
                else:
                    raise AssertionError("current disposable node did not become ready")
                require(status.get("shardId") == "/root" and status.get("peers") == 0
                        and status.get("devMode") is True, "unexpected disposable node identity")
                zero = get("/api/blocks/0/0")
                require(len(zero) == 1 and zero[0]["blockNumber"] == 0, "unexpected genesis response")
                genesis = zero[0]["blockHash"]
                require(re.fullmatch(r"[a-f0-9]{64}", genesis), "invalid genesis hash")
                report.update(genesisBlockHash=genesis, networkId=NETWORK, shardId="/root", peerCount=0)

                class Proxy(BaseHTTPRequestHandler):
                    def log_message(self, *_):
                        pass

                    def do_GET(self):
                        self.forward()

                    def do_POST(self):
                        self.forward()

                    def forward(self):
                        try:
                            require(self.client_address[0] == "127.0.0.1", "non-loopback client")
                            method, path = self.command, self.path
                            signed = method == "POST" and path == "/api/deploy"
                            require((method == "GET" and READS.fullmatch(path)) or
                                    (method == "POST" and (path in EXPLORE or signed)),
                                    "proxy refused unexpected route (including faucet)")
                            size = int(self.headers.get("Content-Length", "0"))
                            require(0 <= size <= 512 * 1024, "request body budget")
                            body = self.rfile.read(size) if method == "POST" else None
                            row = None
                            if signed:
                                expected = active["interrupt"]
                                require(expected in ("install", "smoke"), "unexpected duplicate signed POST")
                                require(len(posts) == (0 if expected == "install" else 1),
                                        "duplicate signed POST")
                                sig = json.loads(body)["signature"]
                                require(SIGNATURE.fullmatch(sig), "invalid signature")
                                pending = json.loads(receipt.read_text())
                                require(pending["stage"] == expected and pending["admission"] == "unknown",
                                        "receipt not durable before POST")
                                identity = pending["receipt"] if expected == "install" else pending["pin"]
                                saved = identity["installDeploy"] if expected == "install" else pending["signature"]
                                require(saved == sig and identity["genesisBlockHash"] == genesis
                                        and identity["networkId"] == NETWORK
                                        and identity["endpoint"] == endpoint, "receipt signature or identity mismatch")
                                row = {"stage": expected, "signature": sig, "receiptBeforePost": True,
                                       "upstreamAcknowledged": False}
                                posts.append(row)
                            code, content_type, response = request(path, method, body)
                            if row is not None:
                                require(code == 200 and json.loads(response) == "Success!\nDeployId is: " + row["signature"],
                                        f"signed POST did not receive exact upstream acknowledgement (HTTP {code})")
                                row["upstreamAcknowledged"] = True
                                # The original request is now accepted; interrupt ONLY the
                                # owned disposable CLI before forwarding the HTTP response.
                                active["child"].terminate()
                                self.close_connection = True
                                return
                            self.send_response(code)
                            self.send_header("Content-Type", content_type)
                            self.send_header("Content-Length", str(len(response)))
                            self.end_headers()
                            self.wfile.write(response)
                        except Exception as error:
                            errors.append(str(error))
                            self.close_connection = True
                            self.send_error(502, "fixture refused request")

                with ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as proxy:
                    endpoint = f"http://127.0.0.1:{proxy.server_port}"
                    server_thread = threading.Thread(target=proxy.serve_forever, daemon=True)
                    server_thread.start()
                    try:
                        env = {**base_env, "RHOGOV_KEY": keys["deployer"]}
                        command = [str(args.nodejs), "--import", "tsx", "scripts/playground-decisions.ts"]

                        def cli(action, *extra, interrupt=None, expected=0):
                            nonlocal child
                            active["interrupt"] = interrupt
                            child = subprocess.Popen(command + [action, *extra, "--node", endpoint,
                                "--pin", str(pin), "--receipt", str(receipt)], cwd=args.candidate,
                                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                            active["child"] = child
                            try:
                                out, err = child.communicate(timeout=1000)
                            except subprocess.TimeoutExpired:
                                child.kill()
                                child.communicate()
                                raise AssertionError("candidate CLI exceeded qualification deadline")
                            finally:
                                active["child"] = None
                                active["interrupt"] = None
                            require(not errors, f"proxy rejected request: {errors[:1]}")
                            if interrupt is not None:
                                require(child.returncode == -15 and posts[-1]["upstreamAcknowledged"],
                                        "candidate was not interrupted after exact acknowledgement")
                                require(child.poll() is not None and lock.read_text() == str(child.pid),
                                        "cannot establish stale disposable lock ownership")
                                lock.unlink()  # only this test-owned dead process lock
                                require(json.loads(receipt.read_text())["stage"] == interrupt,
                                        "interruption did not preserve receipt")
                                return ""
                            require(child.returncode == expected,
                                    "candidate CLI failed: " + err.replace(keys["deployer"], "<redacted>")[-1000:])
                            return out

                        report["phase"] = "install-interruption"
                        cli("ensure", interrupt="install")
                        report["phase"] = "smoke-interruption"
                        cli("ensure", interrupt="smoke")
                        report["phase"] = "receipt-finalization"
                        result = json.loads(cli("ensure"))
                        require(len(posts) == 2 and len({p["signature"] for p in posts}) == 2
                                and not receipt.exists() and not lock.exists(), "receipt recovery did not complete")
                        final_pin = json.loads(pin.read_text())
                        require(final_pin["installDeploy"] == posts[0]["signature"] and
                                final_pin["genesisBlockHash"] == genesis, "published pin changed original identity")
                        report["phase"] = "readback"
                        cli("check")
                        cli("ensure")  # good pin is a pure diagnostic; no third POST
                        back = json.loads(cli("read", result["smoke"]))
                        require(back["id"] == result["smoke"] and back["closed"] is True and
                                back["owner"] == back["by"], "smoke read-back mismatch")
                        cli("read", final_pin["installedBy"] + "/qos-decision-" + "0" * 64, expected=2)
                        require(len(posts) == 2 and not errors, "unexpected extra POST")
                        for row in posts:
                            settled = get("/api/v1/deploy-settlement/" + row["signature"])
                            require(settled.get("deployId") == row["signature"] and
                                    settled.get("stage") == "finalizedSuccess" and
                                    settled.get("finalized") is True and
                                    settled.get("settlementConfirmed") is True,
                                    "original signature not finalized successfully")
                            row["settlement"] = {k: settled.get(k) for k in
                                ("stage", "finalized", "settlementConfirmed", "blockHash")}
                        report.update(completed=True, phase="complete", postCount=2, smokeReadBack=True, missingReadRefused=True,
                                      repeatEnsureNoPost=True, originalInstall=final_pin["installDeploy"],
                                      smokeId=result["smoke"])
                    finally:
                        if child is not None and child.poll() is None:
                            child.kill()
                            child.wait()
                        proxy.shutdown()
                        server_thread.join(timeout=5)
            finally:
                node.terminate()
                try:
                    node.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    node.kill()
                    node.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candidate", "fixture", "binary", "nodejs", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--candidate-commit", required=True)
    parser.add_argument("--fixture-commit", required=True)
    parser.add_argument("--runtime-commit", required=True)
    parser.add_argument("--binary-sha256", required=True)
    args = parser.parse_args()
    for name in ("candidate", "fixture", "binary", "nodejs", "out"):
        setattr(args, name, getattr(args, name).resolve())
    report = {"schema": "rhogov.current-decision-qualification/v1", "completed": False,
              "scope": "disposable single-node receipt recovery only; no production or consensus claim",
              "candidateCommit": args.candidate_commit, "fixtureCommit": args.fixture_commit,
              "runtimeCommit": args.runtime_commit, "binarySha256": args.binary_sha256}
    try:
        qualify(args, report)
    except Exception as error:
        report["error"] = str(error)[:1500]
        raise
    finally:
        args.out.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()

// Local journal: no private keys, only chain identity, signatures and public pin data.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { parseDecisionPin, parseInstallReceipt, type DecisionPin, type InstallReceipt } from "../src/chain/decisions";

export type Admission = "unknown" | "acknowledged";
export type PendingDecision =
  | { stage: "install"; receipt: InstallReceipt; admission: Admission }
  | { stage: "installed"; pin: DecisionPin }
  | { stage: "smoke"; pin: DecisionPin; signature: string; publisher: string; admission: Admission };

function syncDir(path: string): void {
  const fd = openSync(dirname(path), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Atomic, durable replacement. No POST may proceed when recording its signature fails. */
export function durableJson(path: string, value: unknown): void {
  const tmp = path + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify(value, null, 2) + "\n"); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(tmp, path);
    syncDir(path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

function parsePending(v: unknown, endpoint: string): PendingDecision {
  const x = v as Record<string, unknown>;
  if (!x || typeof x !== "object") throw new Error("Invalid pending decision receipt");
  if (x.stage === "installed") return { stage: "installed", pin: parseDecisionPin(x.pin, endpoint) };
  if (x.admission !== "unknown" && x.admission !== "acknowledged") throw new Error("Invalid receipt admission state");
  if (x.stage === "install") return { stage: "install", receipt: parseInstallReceipt(x.receipt, endpoint), admission: x.admission };
  if (x.stage === "smoke" && typeof x.signature === "string" && /^[a-f0-9]{16,200}$/.test(x.signature) &&
      typeof x.publisher === "string" && /^1111[1-9A-HJ-NP-Za-km-z]{20,64}$/.test(x.publisher))
    return { stage: "smoke", pin: parseDecisionPin(x.pin, endpoint), signature: x.signature, publisher: x.publisher, admission: x.admission };
  throw new Error("Invalid pending decision receipt");
}

export class DecisionJournal {
  constructor(readonly path: string, readonly endpoint: string) {}
  read(): PendingDecision | null {
    return existsSync(this.path) ? parsePending(JSON.parse(readFileSync(this.path, "utf8")), this.endpoint) : null;
  }
  write(v: PendingDecision): void { durableJson(this.path, parsePending(v, this.endpoint)); }
  clear(): void { unlinkSync(this.path); syncDir(this.path); }
  /** Fail closed on concurrent runs or a crashed owner. An operator may remove a stale lock only after checking no process owns it. */
  async locked<T>(run: () => Promise<T>): Promise<T> {
    const lock = this.path + ".lock";
    const fd = openSync(lock, "wx", 0o600);
    try {
      writeFileSync(fd, String(process.pid)); fsyncSync(fd); syncDir(lock);
      return await run();
    } finally { closeSync(fd); unlinkSync(lock); syncDir(lock); }
  }
}

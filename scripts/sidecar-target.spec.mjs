/**
 * Regression tests for the sidecar target checks (issue #421).
 *
 * `--target` used to rename a host build: on an arm64 Mac,
 * `--target x86_64-apple-darwin` wrote an arm64 binary, carrying an arm64 Node
 * runtime, as `glassbeetle-api-x86_64-apple-darwin`, and exited 0. These pin
 * that a foreign target is refused before anything is built, and that the
 * architecture check reads ELF, PE and Mach-O headers the way the OS does.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  architectureMismatch,
  binaryArchitectures,
  hostTargetTriple,
  readBinaryArchitectures,
  requestedTarget,
  resolveTargetTriple,
  tripleArchitecture,
} from "./sidecar-target.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ELF_X86_64 = 0x3e;
const ELF_AARCH64 = 0xb7;
const PE_X86_64 = 0x8664;
const PE_AARCH64 = 0xaa64;
const MACHO_X86_64 = 0x01000007;
const MACHO_ARM64 = 0x0100000c;

function elf(machine, { bigEndian = false } = {}) {
  const header = Buffer.alloc(64);
  header.writeUInt32BE(0x7f454c46, 0);
  header[4] = 2; // ELFCLASS64
  header[5] = bigEndian ? 2 : 1;
  if (bigEndian) header.writeUInt16BE(machine, 18);
  else header.writeUInt16LE(machine, 18);
  return header;
}

function pe(machine, signatureAt = 0x80) {
  const header = Buffer.alloc(0x100);
  header.write("MZ", 0, "latin1");
  header.writeUInt32LE(signatureAt, 0x3c);
  if (signatureAt + 6 <= header.length) {
    header.writeUInt32BE(0x50450000, signatureAt);
    header.writeUInt16LE(machine, signatureAt + 4);
  }
  return header;
}

function machO(cpuType) {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeInt32LE(cpuType, 4);
  return header;
}

function universal(cpuTypes, { wide = false } = {}) {
  const entry = wide ? 32 : 20;
  const header = Buffer.alloc(8 + cpuTypes.length * entry);
  header.writeUInt32BE(wide ? 0xcafebabf : 0xcafebabe, 0);
  header.writeUInt32BE(cpuTypes.length, 4);
  cpuTypes.forEach((cpuType, i) => {
    header.writeInt32BE(cpuType, 8 + i * entry);
    // cpusubtype, then offsets that are not cpu types: a reader stepping
    // through with the wrong stride lands on these.
    header.writeInt32BE(3, 8 + i * entry + 4);
    header.writeUInt32BE(0x4000, 8 + i * entry + 8);
  });
  return header;
}

const scratch = mkdtempSync(path.join(tmpdir(), "sidecar-target-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function file(name, contents) {
  const filePath = path.join(scratch, name);
  writeFileSync(filePath, contents);
  return filePath;
}

describe("hostTargetTriple", () => {
  it("maps the platforms the desktop app ships on", () => {
    assert.equal(hostTargetTriple("darwin", "arm64"), "aarch64-apple-darwin");
    assert.equal(hostTargetTriple("darwin", "x64"), "x86_64-apple-darwin");
    assert.equal(
      hostTargetTriple("linux", "arm64"),
      "aarch64-unknown-linux-gnu",
    );
    assert.equal(hostTargetTriple("linux", "x64"), "x86_64-unknown-linux-gnu");
    assert.equal(hostTargetTriple("win32", "x64"), "x86_64-pc-windows-msvc");
    assert.equal(hostTargetTriple("win32", "arm64"), "aarch64-pc-windows-msvc");
  });

  it("refuses a platform or architecture it has no triple for", () => {
    assert.throws(
      () => hostTargetTriple("freebsd", "x64"),
      /Unsupported platform\/architecture: freebsd\/x64/,
    );
    // These used to be named x86_64.
    assert.throws(
      () => hostTargetTriple("linux", "arm"),
      /Unsupported platform\/architecture: linux\/arm/,
    );
    assert.throws(
      () => hostTargetTriple("win32", "ia32"),
      /Unsupported platform\/architecture: win32\/ia32/,
    );
  });
});

describe("requestedTarget", () => {
  it("reads both spellings of --target", () => {
    assert.equal(requestedTarget([]), undefined);
    assert.equal(
      requestedTarget(["--target", "aarch64-apple-darwin"]),
      "aarch64-apple-darwin",
    );
    assert.equal(
      requestedTarget(["--target=aarch64-apple-darwin"]),
      "aarch64-apple-darwin",
    );
  });

  it("refuses a --target with no triple", () => {
    for (const args of [["--target"], ["--target="], ["--target", "--x"]]) {
      assert.throws(
        () => requestedTarget(args),
        /--target needs a target triple/,
        JSON.stringify(args),
      );
    }
  });
});

describe("resolveTargetTriple", () => {
  const host = "aarch64-apple-darwin";

  it("builds for the host when no --target is given", () => {
    assert.equal(resolveTargetTriple(undefined, host), host);
  });

  it("accepts a --target that names the host", () => {
    assert.equal(resolveTargetTriple(host, host), host);
  });

  it("refuses a --target that names another triple", () => {
    assert.throws(
      () => resolveTargetTriple("x86_64-apple-darwin", host),
      (err) => {
        assert.match(
          err.message,
          /^cross-compilation is not supported; build on a x86_64-apple-darwin host/,
        );
        assert.match(err.message, /this host is aarch64-apple-darwin/);
        return true;
      },
    );
  });

  it("defaults to this machine's triple", () => {
    assert.equal(resolveTargetTriple(undefined), hostTargetTriple());
  });
});

describe("tripleArchitecture", () => {
  it("reads the architecture from the first part of the triple", () => {
    assert.equal(tripleArchitecture("x86_64-apple-darwin"), "x86_64");
    assert.equal(tripleArchitecture("aarch64-apple-darwin"), "aarch64");
    assert.equal(tripleArchitecture("arm64-apple-darwin"), "aarch64");
    assert.equal(tripleArchitecture("i686-pc-windows-msvc"), "x86");
    assert.equal(tripleArchitecture("x86_64-pc-windows-msvc"), "x86_64");
  });
});

describe("binaryArchitectures", () => {
  it("reads ELF e_machine in either byte order", () => {
    assert.deepEqual(binaryArchitectures(elf(ELF_X86_64)), ["x86_64"]);
    assert.deepEqual(binaryArchitectures(elf(ELF_AARCH64)), ["aarch64"]);
    assert.deepEqual(
      binaryArchitectures(elf(ELF_AARCH64, { bigEndian: true })),
      ["aarch64"],
    );
  });

  it("reads the PE Machine field behind the MZ stub", () => {
    assert.deepEqual(binaryArchitectures(pe(PE_X86_64)), ["x86_64"]);
    assert.deepEqual(binaryArchitectures(pe(PE_AARCH64)), ["aarch64"]);
  });

  it("reads a thin Mach-O cputype", () => {
    assert.deepEqual(binaryArchitectures(machO(MACHO_X86_64)), ["x86_64"]);
    assert.deepEqual(binaryArchitectures(machO(MACHO_ARM64)), ["aarch64"]);
  });

  it("reads every slice of a universal Mach-O", () => {
    assert.deepEqual(
      binaryArchitectures(universal([MACHO_X86_64, MACHO_ARM64])),
      ["x86_64", "aarch64"],
    );
    assert.deepEqual(
      binaryArchitectures(
        universal([MACHO_X86_64, MACHO_ARM64], { wide: true }),
      ),
      ["x86_64", "aarch64"],
    );
  });

  it("names a machine it does not know instead of guessing", () => {
    assert.deepEqual(binaryArchitectures(elf(0xf3)), ["unknown (0xf3)"]);
  });

  it("returns nothing for files that are not executables", () => {
    assert.deepEqual(binaryArchitectures(Buffer.alloc(0)), []);
    assert.deepEqual(binaryArchitectures(Buffer.from("#!/bin/sh\n")), []);
    // A Java class file shares 0xCAFEBABE; its next word is a version, not
    // a slice count. Padded so the slice table would fit if it were one.
    const javaClass = Buffer.concat([
      Buffer.from("cafebabe0000003d", "hex"),
      Buffer.alloc(4096),
    ]);
    assert.deepEqual(binaryArchitectures(javaClass), []);
    // An MZ stub whose PE signature lies past what was read.
    assert.deepEqual(binaryArchitectures(pe(PE_X86_64, 0x400)), []);
    // A 16-bit Windows executable: MZ, but "NE" where the stub points.
    const newExecutable = pe(PE_X86_64);
    newExecutable.write("NE", 0x80, "latin1");
    assert.deepEqual(binaryArchitectures(newExecutable), []);
  });
});

describe("architectureMismatch", () => {
  it("passes a binary built for the triple's architecture", () => {
    const binary = file("thin-arm64", machO(MACHO_ARM64));
    assert.equal(
      architectureMismatch(binary, "aarch64-apple-darwin", "sidecar"),
      null,
    );
  });

  it("names the mismatch from #421: arm64 contents under an x86_64 name", () => {
    const binary = file("thin-arm64-as-x86_64", machO(MACHO_ARM64));
    const reason = architectureMismatch(
      binary,
      "x86_64-apple-darwin",
      "The compiled sidecar",
    );
    assert.match(reason, /^The compiled sidecar is built for aarch64/);
    assert.match(reason, /x86_64-apple-darwin needs x86_64/);
  });

  it("passes a universal binary that carries the triple's slice", () => {
    const binary = file("universal", universal([MACHO_X86_64, MACHO_ARM64]));
    assert.equal(
      architectureMismatch(binary, "x86_64-apple-darwin", "node"),
      null,
    );
    assert.equal(
      architectureMismatch(binary, "aarch64-apple-darwin", "node"),
      null,
    );
  });

  it("fails a universal binary without the triple's slice", () => {
    const binary = file("universal-x86_64-only", universal([MACHO_X86_64]));
    assert.match(
      architectureMismatch(binary, "aarch64-apple-darwin", "node"),
      /node is built for x86_64, but aarch64-apple-darwin needs aarch64/,
    );
  });

  it("fails a file that is not there", () => {
    const missing = path.join(scratch, "never-written");
    assert.match(
      architectureMismatch(missing, "x86_64-unknown-linux-gnu", "sidecar"),
      /^sidecar could not be read \(ENOENT\)/,
    );
  });

  it("fails a file whose format it cannot read", () => {
    const binary = file("script", "#!/bin/sh\nexit 0\n");
    assert.match(
      architectureMismatch(binary, "x86_64-unknown-linux-gnu", "sidecar"),
      /sidecar is not an executable this script can read/,
    );
  });

  it("agrees with this machine about the Node runtime the build embeds", () => {
    const node = realpathSync(process.execPath);
    assert.ok(
      readBinaryArchitectures(node).length > 0,
      `could not read ${node}`,
    );
    assert.equal(architectureMismatch(node, hostTargetTriple(), "node"), null);
  });
});

describe("node scripts/build-sidecar.mjs --target", () => {
  // No machine builds the desktop app on this triple, so it is foreign
  // everywhere the tests run.
  const foreign = "riscv64gc-unknown-linux-gnu";

  for (const args of [["--target", foreign], [`--target=${foreign}`]]) {
    it(`refuses ${args.join(" ")} before building anything`, () => {
      refusesBeforeBuilding(args);
    });
  }

  function refusesBeforeBuilding(args) {
    const result = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "build-sidecar.mjs"), ...args],
      { cwd: root, encoding: "utf8" },
    );
    const output = `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`;

    assert.equal(result.status, 1, output);
    assert.match(
      result.stderr,
      new RegExp(
        `cross-compilation is not supported; build on a ${foreign} host`,
      ),
      output,
    );
    assert.doesNotMatch(result.stderr, /\n\s+at /, "no stack trace");
    assert.doesNotMatch(
      result.stdout,
      /@glassbeetle\/api|production dependencies|Compiling Rust/,
      output,
    );
    assert.equal(
      existsSync(
        path.join(
          root,
          "apps",
          "desktop",
          "src-tauri",
          "binaries",
          `glassbeetle-api-${foreign}`,
        ),
      ),
      false,
    );
  }
});

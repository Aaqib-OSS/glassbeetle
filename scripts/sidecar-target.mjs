/**
 * Target checks for `scripts/build-sidecar.mjs`.
 *
 * The sidecar embeds the Node runtime that is running the build and is
 * compiled by the host's `rustc` with no `--target`, so it can only ever be
 * built for the host. Tauri and `find_sidecar_binary()` pick the binary by the
 * triple in its filename and never look inside it, so these helpers keep that
 * name honest: `--target` must name the host, and the files that end up in the
 * sidecar are checked against the architecture the triple names (#421).
 *
 * The header is read in Node rather than with `file` or `lipo`, so the check
 * runs the same way on macOS, Linux and Windows.
 */

import { closeSync, openSync, readSync } from "node:fs";

const HOST_SYSTEMS = new Map([
  ["darwin", "apple-darwin"],
  ["linux", "unknown-linux-gnu"],
  ["win32", "pc-windows-msvc"],
]);

const HOST_ARCHITECTURES = new Map([
  ["x64", "x86_64"],
  ["arm64", "aarch64"],
]);

/**
 * The triple for the machine running the build.
 *
 * Only the two architectures Node and Tauri both ship for are named; any other
 * is refused rather than called x86_64, which is what a Windows arm64 host, or
 * a 32-bit ARM Linux one, used to get.
 * @param {string} [platform] - Defaults to `process.platform`.
 * @param {string} [arch] - Defaults to `process.arch`.
 * @returns {string} A Rust target triple.
 */
export function hostTargetTriple(
  platform = process.platform,
  arch = process.arch,
) {
  const system = HOST_SYSTEMS.get(platform);
  const cpu = HOST_ARCHITECTURES.get(arch);
  if (!system || !cpu) {
    throw new Error(`Unsupported platform/architecture: ${platform}/${arch}`);
  }
  return `${cpu}-${system}`;
}

/**
 * The `--target` value from the script's arguments, in either the
 * `--target <triple>` or the `--target=<triple>` form.
 * @param {string[]} args - The arguments after the script name.
 * @returns {string|undefined} The triple, or undefined when not given.
 * @throws {Error} When `--target` has no value.
 */
export function requestedTarget(args) {
  let target;
  for (let i = 0; i < args.length; i++) {
    let value;
    if (args[i] === "--target") {
      value = args[++i];
    } else if (args[i].startsWith("--target=")) {
      value = args[i].slice("--target=".length);
    } else {
      continue;
    }
    if (!value || value.startsWith("-")) {
      throw new Error(
        "--target needs a target triple, e.g. --target aarch64-apple-darwin",
      );
    }
    target = value;
  }
  return target;
}

/**
 * The triple to build for. A `--target` naming anything but the host is
 * refused: honouring it would only rename a host build.
 * @param {string|undefined} explicitTarget - The `--target` value, if any.
 * @param {string} [host] - The host triple.
 * @returns {string} The host triple.
 * @throws {Error} When `explicitTarget` names another triple.
 */
export function resolveTargetTriple(explicitTarget, host = hostTargetTriple()) {
  if (explicitTarget && explicitTarget !== host) {
    throw new Error(
      `cross-compilation is not supported; build on a ${explicitTarget} host ` +
        `(this host is ${host}). The sidecar embeds this machine's Node ` +
        `runtime and is compiled by this machine's rustc.`,
    );
  }
  return host;
}

/**
 * The architecture a target triple names, in the spelling
 * `binaryArchitectures()` reports.
 * @param {string} triple - e.g. `aarch64-apple-darwin`.
 * @returns {string} e.g. `aarch64`.
 */
export function tripleArchitecture(triple) {
  const arch = String(triple).split("-")[0];
  if (arch === "arm64") return "aarch64";
  if (/^i[3-6]86$/.test(arch)) return "x86";
  return arch;
}

const ELF_MACHINES = new Map([
  [0x03, "x86"],
  [0x28, "arm"],
  [0x3e, "x86_64"],
  [0xb7, "aarch64"],
]);

const PE_MACHINES = new Map([
  [0x014c, "x86"],
  [0x01c4, "arm"],
  [0x8664, "x86_64"],
  [0xaa64, "aarch64"],
]);

const MACHO_CPU_TYPES = new Map([
  [7, "x86"],
  [12, "arm"],
  [0x01000007, "x86_64"],
  [0x0100000c, "aarch64"],
]);

// A Java class file starts with the same 0xCAFEBABE; its next word is the
// class file version (45 and up), where a universal binary has its slice count.
const MAX_FAT_SLICES = 20;

function machine(table, value) {
  return table.get(value) ?? `unknown (0x${value.toString(16)})`;
}

/**
 * The CPU architectures an executable header declares.
 *
 * Reads ELF, PE and Mach-O, including a universal (fat) Mach-O, which declares
 * one architecture per slice.
 * @param {Buffer} header - The start of the file.
 * @returns {string[]} The architectures, or `[]` when the header is not one of
 *   those formats.
 */
export function binaryArchitectures(header) {
  if (header.length < 4) return [];

  // ELF: e_machine at 18, in the byte order EI_DATA (byte 5) declares.
  if (header.readUInt32BE(0) === 0x7f454c46) {
    if (header.length < 20) return [];
    const value =
      header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18);
    return [machine(ELF_MACHINES, value)];
  }

  // PE: "MZ", then the offset of the "PE\0\0" signature at 0x3C, then Machine.
  if (header[0] === 0x4d && header[1] === 0x5a) {
    if (header.length < 0x40) return [];
    const pe = header.readUInt32LE(0x3c);
    if (pe + 6 > header.length || header.readUInt32BE(pe) !== 0x50450000) {
      return [];
    }
    return [machine(PE_MACHINES, header.readUInt16LE(pe + 4))];
  }

  // Universal Mach-O: big-endian slice table, 20-byte fat_arch entries, or
  // 32-byte fat_arch_64 ones under 0xCAFEBABF.
  const magicBE = header.readUInt32BE(0);
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    if (header.length < 8) return [];
    const count = header.readUInt32BE(4);
    const entry = magicBE === 0xcafebabf ? 32 : 20;
    if (count === 0 || count > MAX_FAT_SLICES) return [];
    if (8 + count * entry > header.length) return [];
    const slices = [];
    for (let i = 0; i < count; i++) {
      slices.push(machine(MACHO_CPU_TYPES, header.readInt32BE(8 + i * entry)));
    }
    return slices;
  }

  // Thin Mach-O, 32- or 64-bit, in either byte order.
  if (header.length < 8) return [];
  const magicLE = header.readUInt32LE(0);
  if (magicLE === 0xfeedface || magicLE === 0xfeedfacf) {
    return [machine(MACHO_CPU_TYPES, header.readInt32LE(4))];
  }
  if (magicBE === 0xfeedface || magicBE === 0xfeedfacf) {
    return [machine(MACHO_CPU_TYPES, header.readInt32BE(4))];
  }

  return [];
}

/**
 * Reads enough of a file to hold any of the headers above.
 * @param {string} filePath - The file to read.
 * @returns {string[]} See `binaryArchitectures()`.
 */
export function readBinaryArchitectures(filePath) {
  const header = Buffer.alloc(64 * 1024);
  const fd = openSync(filePath, "r");
  try {
    const bytes = readSync(fd, header, 0, header.length, 0);
    return binaryArchitectures(header.subarray(0, bytes));
  } finally {
    closeSync(fd);
  }
}

/**
 * Explains why a file cannot ship under a triple, or returns null when it can.
 * A universal Mach-O passes when one of its slices is the triple's
 * architecture: the official macOS Node installer ships one.
 * @param {string} filePath - The executable to check.
 * @param {string} triple - The triple its name claims.
 * @param {string} label - What the file is, for the message.
 * @returns {string|null} The reason, or null when the file matches.
 */
export function architectureMismatch(filePath, triple, label) {
  const expected = tripleArchitecture(triple);
  let found;
  try {
    found = readBinaryArchitectures(filePath);
  } catch (err) {
    return `${label} could not be read (${err.code ?? err.message}): ${filePath}`;
  }
  if (found.includes(expected)) return null;
  const actual =
    found.length > 0
      ? `built for ${found.join(", ")}`
      : "not an executable this script can read (ELF, PE or Mach-O)";
  return `${label} is ${actual}, but ${triple} needs ${expected}: ${filePath}`;
}

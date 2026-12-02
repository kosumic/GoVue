#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo"

# The Node step bundles the scripts used in the YouTube and token WebViews.
npm --prefix native-shell run page:build
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$repo/native-shell/app/target}"
export GOVUE_APP_ID=io.github.kaminarios.govue
if [[ "${GOVUE_PREVIEW:-0}" == 1 ]]; then
  GOVUE_APP_ID=io.github.kaminarios.govue.nsh
fi
cargo build --lib --locked --release --manifest-path native-shell/app/Cargo.toml --target aarch64-linux-android
GOVUE_NSH_ANDROID_JAVA=$(cargo metadata --offline --locked --format-version 1 \
    --manifest-path native-shell/app/Cargo.toml --filter-platform aarch64-linux-android |
    node --input-type=module -e '
      import { execFileSync } from "node:child_process";
      import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
      import { dirname, join, resolve } from "node:path";
      const packages = JSON.parse(readFileSync(0, "utf8")).packages;
      const android = packages.find((entry) => entry.name === "nsh-platform-android");
      const controls = packages.find((entry) => entry.name === "nsh-system-controls");
      if (!android) throw Error("The locked Native Shell Android package is unavailable.");
      if (!controls) throw Error("The locked Native Shell system controls are unavailable.");
      const libraries = "native-shell/android/build/govue/libs";
      mkdirSync(libraries, { recursive: true });
      copyFileSync(join(dirname(controls.manifest_path), "android/nsh-system-controls.jar"),
        join(libraries, "nsh-system-controls.jar"));
      if (process.env.NSH_SOURCE) {
        console.log(join(process.env.NSH_SOURCE, "crates/nsh-platform-android/java"));
      } else {
        const host = resolve("native-shell/android/build/govue",
          `nsh-platform-android-${android.version}`, "java");
        rmSync(host, { recursive: true, force: true });
        cpSync(join(dirname(android.manifest_path), "java"), host, { recursive: true });
        // NSH 0.8.0 checks an API-28 class while supporting API 26.
        execFileSync("patch", ["--batch", "-p1", "-i",
          resolve("native-shell/android/patches/nsh-0.8.0-text-layouts-api26.patch")], { cwd: host });
        console.log(host);
      }
    ')
export GOVUE_NSH_ANDROID_JAVA

inputs="$repo/native-shell/android/build/govue"
mkdir -p "$inputs/jniLibs/arm64-v8a"
"$(dirname -- "$CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER")/llvm-strip" --strip-unneeded \
  -o "$inputs/jniLibs/arm64-v8a/libnsh.so" "$CARGO_TARGET_DIR/aarch64-linux-android/release/libnsh.so"
install -D -m 644 assets/icon.png "$inputs/res/drawable-nodpi/govue_icon.png"
"${GRADLE:-gradle}" -p native-shell/android assembleRelease "$@"

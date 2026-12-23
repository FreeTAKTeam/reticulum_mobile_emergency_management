#!/usr/bin/env python3
"""Write the trusted catalogue for the plugin installers bundled into the complete REM APK.

usage: bundled-plugin-catalog.py <aapt> <apksigner> <assets/rem-plugins> <plugins source dir>

Identity, version, hash and signer are read from the exact APK files being bundled, named
<plugin>-<sha256>.apk. plugins/<plugin>/activation-profile.json, when present, adds the
operator-facing text, defaults and health check. REM reads the result as rem-plugins/catalog.json.
"""
import hashlib, json, pathlib, re, subprocess, sys

META = re.compile(r'A: android:name\(0x01010003\)="rem\.plugin\.(id|displayName|version)" \(Raw: "[^"]*"\)\s+'
                  r'A: android:value\(0x01010024\)="([^"]*)"')


def manifest_meta(xmltree):
    """
    >>> manifest_meta('A: android:name(0x01010003)="rem.plugin.id" (Raw: "rem.plugin.id")\\n'
    ...               '  A: android:value(0x01010024)="org.example.plugin" (Raw: "org.example.plugin")')
    {'id': 'org.example.plugin'}
    """
    return dict(META.findall(xmltree))


def run(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout


def entry(aapt, apksigner, apk, sources):
    name, sha256 = re.fullmatch(r"([a-z0-9-]+)-([a-f0-9]{64})\.apk", apk.name).groups()
    if hashlib.sha256(apk.read_bytes()).hexdigest() != sha256:
        raise SystemExit(f"{apk.name}: file name does not match its SHA-256")
    package, version_code = re.search(r"package: name='([^']+)' versionCode='(\d+)'", run(aapt, "dump", "badging", str(apk))).groups()
    meta = manifest_meta(run(aapt, "dump", "xmltree", str(apk), "AndroidManifest.xml"))
    signers = re.findall(r"Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})", run(apksigner, "verify", "--print-certs", str(apk)))
    if len(signers) != 1 or set(meta) != {"id", "displayName", "version"}:
        raise SystemExit(f"{apk.name}: expected one signer and a complete REM plugin manifest")
    profile = sources / name / "activation-profile.json"
    return {
        **(json.loads(profile.read_text()) if profile.is_file() else {}),
        "pluginId": meta["id"], "displayName": meta["displayName"], "version": meta["version"],
        "packageName": package, "versionCode": int(version_code),
        "asset": apk.name, "sha256": sha256, "signerFingerprint": signers[0],
    }


if __name__ == "__main__":
    aapt, apksigner, assets, sources = sys.argv[1:]
    plugins = [entry(aapt, apksigner, apk, pathlib.Path(sources)) for apk in sorted(pathlib.Path(assets).glob("*.apk"))]
    if len({plugin["pluginId"] for plugin in plugins}) != len(plugins):
        raise SystemExit("Bundled plugins must have distinct IDs")
    (pathlib.Path(assets) / "catalog.json").write_text(json.dumps({"version": 1, "plugins": plugins}, indent=1) + "\n")

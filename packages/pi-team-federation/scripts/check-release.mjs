import { readFileSync } from "node:fs";

const { version, dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
// The unreleased workspace library already has receiveDirect; npm's 0.2.0 does not.
const range = dependencies["pi-durable-inbox"];
const [, major, minor] = /^\^(\d+)\.(\d+)\.\d+$/.exec(range) ?? [];
if (!(Number(major) > 0 || (major === "0" && Number(minor) >= 3))) {
	throw new Error("Federation needs pi-durable-inbox ^0.3.0 or later. See RELEASING.md.");
}
if (!readFileSync("CHANGELOG.md", "utf8").split("\n").some(line => line.startsWith(`## ${version} - `))) {
	throw new Error("CHANGELOG.md has no entry for this version. See RELEASING.md.");
}

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// UNIT_BOUNDARY_DESCRIPTION: Keeps Selkies' worker decoding on Safari but uses its existing canvas output, avoiding the video element's denied play(). Only patch copied build assets, never the download cache.
const assets = join(process.argv[2], "assets");
const bundles = readdirSync(assets).filter((name) =>
  /^selkies-core-.*\.js$/.test(name),
);
if (bundles.length !== 1) {
  throw new Error(`Expected one Selkies core bundle, found ${bundles.length}`);
}
const bundle = join(assets, bundles[0]);
const source = readFileSync(bundle, "utf8");
const original = "if (typeof VideoTrackGenerator !== 'undefined') {";
const replacement =
  "if (typeof VideoTrackGenerator !== 'undefined' && !(/Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent))) {";
const matches = source.split(original).length - 1;
if (matches !== 1) {
  throw new Error(`Expected one worker VideoTrackGenerator guard, found ${matches}`);
}
writeFileSync(bundle, source.replace(original, replacement));

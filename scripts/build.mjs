import { build } from "esbuild";
import { builds, copyStatic } from "./build-config.mjs";

await Promise.all(builds.map(({ config }) => build(config)));
await copyStatic();
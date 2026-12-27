import { createHash } from "node:crypto";
import { createReadStream, promises as fs, type Stats } from "node:fs";
import path from "node:path";

type Variant = { hash: string; size: number };
const directory = path.join(process.cwd(), ".next", "ad-images");
let manifest: Promise<Record<string, Variant>> | undefined;
const checked = new Map<string, { stamp: string; matches: Promise<boolean> }>();

async function matchesSource(file: string, hash: string) {
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(file)) digest.update(chunk);
	return digest.digest("hex") === hash;
}

/** 挂载的数据可能与构建时不同，绝不能只按文件名返回旧的广告图。 */
export async function getAdVariant(file: string, stat: Stats) {
	manifest ??= fs.readFile(path.join(directory, "index.json"), "utf8")
		.then((text) => JSON.parse(text) as Record<string, Variant>)
		.catch(() => ({}));
	const variant = (await manifest)[path.basename(file)];
	if (!variant || variant.size !== stat.size) return null;

	const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`;
	let check = checked.get(file);
	if (check?.stamp !== stamp) {
		check = { stamp, matches: matchesSource(file, variant.hash).catch(() => false) };
		checked.set(file, check);
	}
	if (!(await check.matches)) return null;
	const target = path.join(directory, variant.hash + ".webp");
	const info = await fs.stat(target).catch(() => null);
	return info?.isFile() ? { target, stat: info } : null;
}

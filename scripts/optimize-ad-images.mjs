import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { parse as parseYaml } from "yaml";

async function localAdFiles(dataDir) {
	const yaml = /^ya?ml$/i.test(process.env.DATA_FILE_FORMAT ?? "");
	for (const ext of yaml ? ["yaml", "yml", "json"] : ["json", "yaml", "yml"]) {
		try {
			const text = await fs.readFile(path.join(dataDir, "nav." + ext), "utf8");
			const nav = ext === "json" ? JSON.parse(text) : parseYaml(text);
			const files = new Set();
			for (const ad of nav.ads ?? []) {
				const match = /^\/uploads\/([\w.-]+\.png)(?:[?#].*)?$/i.exec(ad.image ?? "");
				if (match && ad.enabled !== false) files.add(match[1]);
			}
			return files;
		} catch (error) {
			if (error.code !== "ENOENT") break;
		}
	}
	return [];
}

/** 只优化构建副本。静态托管保留原路径和格式，允许用户直接替换图片。 */
export async function optimizeAdImages(dataDir, uploadsDir, webpCache) {
	let saved = 0;
	const variants = Object.create(null);
	for (const name of await localAdFiles(dataDir)) {
		try {
			const file = path.join(uploadsDir, name);
			const stat = await fs.lstat(file);
			if (!stat.isFile() || stat.size < 128 * 1024 || stat.size > 16 * 1024 * 1024) continue;
			const input = await fs.readFile(file);
			const image = sharp(input, { limitInputPixels: 16 * 1024 * 1024 });
			const meta = await image.metadata();
			// 不转换动画、带色彩配置或方向信息的素材。
			if (meta.format !== "png" || meta.hasProfile || meta.orientation ||
				meta.depth !== "uchar" || input.includes("acTL")) continue;
			const output = webpCache
				? await image.clone().webp({ lossless: true, effort: 3 }).toBuffer()
				: await image.clone().png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
			if (output.length >= input.length) continue;
			const pixels = await image.ensureAlpha().raw().toBuffer();
			if (!pixels.equals(await sharp(output).ensureAlpha().raw().toBuffer())) continue;
			if (webpCache) {
				const hash = createHash("sha256").update(input).digest("hex");
				await fs.mkdir(webpCache, { recursive: true });
				await fs.writeFile(path.join(webpCache, hash + ".webp"), output);
				variants[name] = { hash, size: input.length };
			} else {
				const tmp = file + "." + randomUUID() + ".tmp";
				try {
					await fs.writeFile(tmp, output);
					await fs.rename(tmp, file);
				} catch (error) {
					await fs.unlink(tmp).catch(() => {});
					throw error;
				}
			}
			saved += input.length - output.length;
		} catch {
			// 素材缺失或无法无损编码时继续使用原图。
		}
	}
	if (webpCache && saved) {
		await fs.writeFile(path.join(webpCache, "index.json"), JSON.stringify(variants));
	}
	console.log(`[ad-images] 无损优化节省 ${saved} 字节`);
}

"use client";

import { strFromU8, strToU8, unzip, zip } from "fflate";
import { toPublicNavConfig } from "@/lib/site-access-config";
import type { NavConfig, WebsiteData } from "@/types";

export const isHtmlDeployment =
	process.env.NEXT_PUBLIC_DEPLOYMENT_MODE === "html";

const MAX_ZIP_SIZE = 10 * 1024 * 1024;
const MAX_CONFIG_SIZE = 20 * 1024 * 1024;

function downloadBlob(fileName: string, blob: Blob) {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = fileName;
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function configJson(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

export async function downloadConfigZip(nav: NavConfig, websiteData: WebsiteData) {
	const bytes = await new Promise<Uint8Array>((resolve, reject) => {
		zip(
			{
				"nav.json": strToU8(configJson(toPublicNavConfig(nav))),
				"website.json": strToU8(configJson(websiteData)),
			},
			{ level: 6 },
			(error, result) => error ? reject(error) : resolve(result),
		);
	});
	const arrayBuffer = bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer;
	const date = new Date().toISOString().slice(0, 10);
	downloadBlob(
		`go-nav-config-${date}.zip`,
		new Blob([arrayBuffer], { type: "application/zip" }),
	);
}

function findZipEntry(
	files: Record<string, Uint8Array>,
	fileName: "nav.json" | "website.json",
) {
	const direct = files[fileName];
	if (direct) return direct;
	const entry = Object.entries(files).find(
		([name]) => name.split("/").filter(Boolean).at(-1) === fileName,
	);
	return entry?.[1];
}

function parseConfigEntry<T>(bytes: Uint8Array, fileName: string): T {
	if (bytes.byteLength > MAX_CONFIG_SIZE) {
		throw new Error(`${fileName} 解压后超过 20 MB`);
	}
	try {
		return JSON.parse(strFromU8(bytes)) as T;
	} catch {
		throw new Error(`${fileName} 不是有效的 JSON`);
	}
}

export async function readConfigZip(file: File): Promise<{
	nav: NavConfig;
	websiteData: WebsiteData;
}> {
	if (file.size > MAX_ZIP_SIZE) {
		throw new Error("ZIP 文件不能超过 10 MB");
	}

	let files: Record<string, Uint8Array>;
	try {
		const bytes = new Uint8Array(await file.arrayBuffer());
		let totalSize = 0;
		files = await new Promise((resolve, reject) => {
			unzip(bytes, {
				filter({ name, originalSize }) {
					if (!/(^|\/)(nav|website)\.json$/.test(name)) return false;
					totalSize += originalSize;
					if (originalSize > MAX_CONFIG_SIZE || totalSize > MAX_CONFIG_SIZE * 2) {
						throw new RangeError("ZIP 中的配置文件过大");
					}
					return true;
				},
			}, (error, result) => error ? reject(error) : resolve(result));
		});
	} catch {
		throw new Error("无法解压该文件，请选择有效的 ZIP 配置包");
	}

	const navBytes = findZipEntry(files, "nav.json");
	const websiteBytes = findZipEntry(files, "website.json");
	if (!navBytes || !websiteBytes) {
		throw new Error("ZIP 中必须同时包含 nav.json 和 website.json");
	}

	const nav = parseConfigEntry<NavConfig>(navBytes, "nav.json");
	const websiteData = parseConfigEntry<WebsiteData>(
		websiteBytes,
		"website.json",
	);
	if (!nav || typeof nav !== "object" || Array.isArray(nav)) {
		throw new Error("nav.json 的内容格式不正确");
	}
	if (!websiteData || !Array.isArray(websiteData.categories)) {
		throw new Error("website.json 缺少 categories 数组");
	}
	return { nav: toPublicNavConfig(nav), websiteData };
}

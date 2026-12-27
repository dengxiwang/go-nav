import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { withFileLock } from "./file-lock";
import { DATA_DIR } from "./paths";

type WindowEntry = { count: number; resetAt: number };
type Bucket = Record<string, WindowEntry>;

// 反向代理应覆盖客户端提供的转发头，只传递已核实的来源。
function getRequestKey(req: Request): string {
	const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
		|| req.headers.get("x-real-ip")?.trim() || "";
	return isIP(ip) ? ip.toLowerCase() : "unknown";
}

async function readBucket(file: string): Promise<Bucket> {
	try {
		return JSON.parse(await fs.readFile(file, "utf8")) as Bucket;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

/**
 * 同一 DATA_DIR 下各进程共用固定窗口。按摘要分桶，文件数有界，不存明文 IP。
 * 登录和解锁在锁内校验，成功清零；投稿没有校验回调，每次消耗一个名额。
 */
export function createRequestLimit(
	scope: "login" | "unlock" | "submission",
	max: number,
	windowMs: number,
) {
	return async (req: Request, verify?: () => boolean | Promise<boolean>) => {
		const id = createHash("sha256").update(getRequestKey(req)).digest("hex");
		const file = path.join(DATA_DIR, ".request-limits", `${scope}-${id.slice(0, 2)}.json`);
		return withFileLock(`${file}.lock`, async () => {
			const bucket = await readBucket(file);
			const now = Date.now();
			for (const key of Object.keys(bucket)) {
				if (bucket[key].resetAt <= now) delete bucket[key];
			}
			const entry = bucket[id];
			if (entry?.count >= max) {
				return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
			}

			const success = verify ? await verify() : false;
			if (success) {
				if (!entry) return { allowed: true, retryAfter: 0 };
				delete bucket[id];
			} else if (entry) {
				entry.count += 1;
			} else {
				if (Object.keys(bucket).length >= 1024) {
					return { allowed: false, retryAfter: 60 };
				}
				bucket[id] = { count: 1, resetAt: now + windowMs };
			}

			const tmp = `${file}.${randomUUID()}.tmp`;
			try {
				await fs.writeFile(tmp, JSON.stringify(bucket), { mode: 0o600 });
				await fs.rename(tmp, file);
			} catch (error) {
				await fs.unlink(tmp).catch(() => {});
				throw error;
			}
			return { allowed: !verify || success, retryAfter: 0 };
		}).catch(() => {
			throw new Error("暂时无法检查请求频率，请稍后重试");
		});
	};
}

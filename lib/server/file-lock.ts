import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 30_000;
const LOCK_RETRY_MS = 25;

function hasErrorCode(error: unknown, code: string): boolean {
	return (error as NodeJS.ErrnoException)?.code === code;
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeStaleLock(lockFile: string): Promise<boolean> {
	try {
		const stat = await fs.stat(lockFile);
		if (Date.now() - stat.mtimeMs <= STALE_LOCK_MS) return false;
		await fs.unlink(lockFile);
		return true;
	} catch (error) {
		if (hasErrorCode(error, "ENOENT")) return true;
		throw error;
	}
}

async function acquireFileLock(lockFile: string): Promise<() => Promise<void>> {
	await fs.mkdir(path.dirname(lockFile), { recursive: true });
	const deadline = Date.now() + LOCK_TIMEOUT_MS;

	while (Date.now() < deadline) {
		const token = randomUUID();
		let handle: Awaited<ReturnType<typeof fs.open>>;
		try {
			handle = await fs.open(lockFile, "wx", 0o600);
		} catch (error) {
			if (!hasErrorCode(error, "EEXIST")) throw error;
			if (await removeStaleLock(lockFile)) continue;
			await wait(LOCK_RETRY_MS);
			continue;
		}

		try {
			await handle.writeFile(token, "utf-8");
		} catch (error) {
			await handle.close().catch(() => undefined);
			await fs.unlink(lockFile).catch(() => undefined);
			throw error;
		}

		return async () => {
			try {
				await handle.close();
			} finally {
				try {
					const owner = await fs.readFile(lockFile, "utf-8");
					if (owner === token) await fs.unlink(lockFile);
				} catch (error) {
					if (!hasErrorCode(error, "ENOENT")) throw error;
				}
			}
		};
	}

	throw new Error("数据正在被其他操作占用，请稍后重试");
}

/** 在共享数据目录用排他创建协调短时间写入；异常退出后可回收过期锁。 */
export async function withFileLock<T>(
	lockFile: string,
	task: () => T | Promise<T>,
): Promise<T> {
	const release = await acquireFileLock(lockFile);
	try {
		return await task();
	} finally {
		await release();
	}
}

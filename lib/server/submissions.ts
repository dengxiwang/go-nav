import { randomUUID } from "node:crypto";
import { withFileLock } from "./file-lock";
import type {
	SiteSubmission,
	SubmissionData,
	SubmissionInput,
} from "@/types";
import { SUBMISSIONS_FILE } from "@/lib/server/paths";
import { readJsonOr, writeJsonAtomic } from "@/lib/server/store";

const EMPTY_SUBMISSIONS: SubmissionData = { submissions: [] };
const SUBMISSIONS_LOCK_FILE = `${SUBMISSIONS_FILE}.lock`;
let localMutationQueue: Promise<void> = Promise.resolve();

/**
 * 投稿的“读取 -> 判断 -> 写入”必须在同一把锁内完成。
 * Promise 队列保护当前 Node 进程，锁文件保护共享同一 DATA_DIR 的多个进程。
 */
export function withSubmissionMutationLock<T>(
	task: () => T | Promise<T>,
): Promise<T> {
	const operation = localMutationQueue.then(() =>
		withFileLock(SUBMISSIONS_LOCK_FILE, task),
	);
	localMutationQueue = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation;
}

export function readSubmissionData(): SubmissionData {
	const data = readJsonOr<SubmissionData>(SUBMISSIONS_FILE, EMPTY_SUBMISSIONS);
	return {
		submissions: Array.isArray(data.submissions) ? data.submissions : [],
	};
}

export function writeSubmissionData(data: SubmissionData): void {
	writeJsonAtomic(SUBMISSIONS_FILE, data);
}

export function createSubmission(input: SubmissionInput): SiteSubmission {
	const now = new Date().toISOString();
	return {
		id: randomUUID(),
		status: "pending",
		title: input.title,
		url: input.url,
		icon: input.icon,
		description: input.description,
		submitterName: input.submitterName,
		contact: input.contact,
		note: input.note,
		createdAt: now,
		updatedAt: now,
	};
}

export function sortSubmissions(items: SiteSubmission[]): SiteSubmission[] {
	return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

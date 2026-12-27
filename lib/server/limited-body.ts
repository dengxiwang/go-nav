/**
 * Content-Length 可能缺失，分块传输时也必须在读取过程中限制实际字节数。
 * 调用方提供原有的错误类型和提示，超限时停止读取剩余数据。
 */
export async function readLimitedBody(
	message: Request | Response,
	maxBytes: number,
	tooLarge: () => Error,
): Promise<Buffer> {
	if (Number(message.headers.get("content-length")) > maxBytes) {
		await message.body?.cancel().catch(() => {});
		throw tooLarge();
	}
	if (!message.body) return Buffer.alloc(0);

	const reader = message.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw tooLarge();
			}
			chunks.push(value);
		}
		return Buffer.concat(chunks, total);
	} finally {
		reader.releaseLock();
	}
}

export class BodyTooLargeError extends Error {}

/** 登录和解锁仅提交少量字段，限制整个请求而非只检查解析后的密码长度。 */
export async function readAuthBody(req: Request): Promise<Record<string, unknown>> {
	const bytes = await readLimitedBody(req, 16 * 1024, () => new BodyTooLargeError());
	const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("invalid body");
	}
	return value as Record<string, unknown>;
}

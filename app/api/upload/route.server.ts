import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/server/auth";
import { saveImageAsset } from "@/lib/server/image-hosting";
import { readNav } from "@/lib/server/store";
import { BodyTooLargeError } from "@/lib/server/limited-body";

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_FORM_BYTES = MAX_IMAGE_BYTES + 64 * 1024;

async function readUploadForm(req: Request): Promise<FormData> {
	if (Number(req.headers.get("content-length")) > MAX_FORM_BYTES) {
		await req.body?.cancel().catch(() => {});
		throw new BodyTooLargeError();
	}
	let size = 0;
	const limited = req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			size += chunk.byteLength;
			if (size > MAX_FORM_BYTES) throw new BodyTooLargeError();
			controller.enqueue(chunk);
		},
	}));
	try {
		return await new Response(limited, { headers: req.headers }).formData();
	} catch (error) {
		if (size > MAX_FORM_BYTES) throw new BodyTooLargeError();
		throw error;
	}
}

const ALLOWED_UPLOAD_TYPES = new Map([
	["image/png", [".png"]],
	["image/jpeg", [".jpg", ".jpeg"]],
	["image/gif", [".gif"]],
	["image/webp", [".webp"]],
	["image/svg+xml", [".svg"]],
	["image/x-icon", [".ico"]],
	["image/vnd.microsoft.icon", [".ico"]],
]);

function getFileExtension(name: string) {
	const dot = name.lastIndexOf(".");
	return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function isAllowedUpload(type: string, name: string) {
	const ext = getFileExtension(name);
	if (!ext) return false;
	if (type) {
		return ALLOWED_UPLOAD_TYPES.get(type)?.includes(ext) ?? false;
	}
	for (const exts of ALLOWED_UPLOAD_TYPES.values()) {
		if (exts.includes(ext)) return true;
	}
	return false;
}

/**
 * 上传文件到当前配置的素材存储，返回 { url }。
 * 默认存入 data/uploads；启用图床后会上传到远端并返回 /img/... 或完整 URL。
 * 鉴权。支持 multipart/form-data（字段名 file）。
 */
export async function POST(req: Request) {
	const store = await cookies();
	if (!verifySession(store.get(SESSION_COOKIE)?.value)) {
		return NextResponse.json({ error: "未登录" }, { status: 401 });
	}
	const contentType = req.headers.get("content-type") || "";
	if (!contentType.includes("multipart/form-data")) {
		return NextResponse.json({ error: "需要 multipart/form-data" }, { status: 400 });
	}
	try {
		const form = await readUploadForm(req);
		const file = form.get("file");
		if (!(file instanceof Blob)) {
			return NextResponse.json({ error: "缺少 file 字段" }, { status: 400 });
		}
		if (file.size > MAX_IMAGE_BYTES) throw new BodyTooLargeError();
		const originalName =
			(file as unknown as { name?: string }).name || `upload-${Date.now()}.bin`;
		if (!isAllowedUpload(file.type, originalName)) {
			return NextResponse.json(
				{ error: "仅支持 png / jpg / gif / webp / svg / ico 图片" },
				{ status: 415 },
			);
		}
		const bytes = Buffer.from(await file.arrayBuffer());
		const imageUpload = readNav().imageUpload;
		const url = await saveImageAsset(originalName, bytes, {
			contentType: file.type,
			compress: imageUpload?.compress === true,
			forceWebp: imageUpload?.convertToWebp === true,
		});
		return NextResponse.json({ url });
	} catch (e) {
		if (e instanceof BodyTooLargeError) {
			return NextResponse.json({ error: "图片大小不能超过 16 MB" }, { status: 413 });
		}
		return NextResponse.json({ error: (e as Error).message }, { status: 500 });
	}
}

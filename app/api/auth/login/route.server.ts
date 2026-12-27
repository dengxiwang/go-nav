import { NextResponse } from "next/server";
import {
	SESSION_COOKIE, SESSION_TTL_MS, adminPasswordConfigured, checkCredentials, createSession,
} from "@/lib/server/auth";
import { BodyTooLargeError, readAuthBody } from "@/lib/server/limited-body";
import { createRequestLimit } from "@/lib/server/request-limit";

const checkLogin = createRequestLimit("login", 10, 10 * 60 * 1000);

function isSecureRequest(req: Request): boolean {
	const forwardedProto = req.headers
		.get("x-forwarded-proto")
		?.split(",")[0]
		?.trim()
		.toLowerCase();
	if (forwardedProto) return forwardedProto === "https";

	const forwarded = req.headers.get("forwarded")?.toLowerCase();
	if (forwarded?.includes("proto=https")) return true;

	try {
		return new URL(req.url).protocol === "https:";
	} catch {
		return false;
	}
}

/**
 * 登录接口：POST { username, password } → 设置 httpOnly cookie
 */
export async function POST(req: Request) {
	if (!adminPasswordConfigured()) {
		return NextResponse.json(
			{ error: "后台登录未启用，请在服务器配置非默认的 ADMIN_PASS 后重启" },
			{ status: 503 },
		);
	}
	let username = "";
	let password = "";
	try {
		const body = await readAuthBody(req);
		username = typeof body.username === "string" ? body.username : "";
		password = typeof body.password === "string" ? body.password : "";
	} catch (error) {
		if (error instanceof BodyTooLargeError) {
			return NextResponse.json({ error: "请求内容过大" }, { status: 413 });
		}
		return NextResponse.json({ error: "invalid body" }, { status: 400 });
	}

	const result = await checkLogin(req, () => checkCredentials(username, password))
		.catch(() => null);
	if (!result) {
		return NextResponse.json({ error: "暂时无法登录，请稍后重试" }, { status: 503 });
	}
	if (result.retryAfter) {
		return NextResponse.json(
			{ error: "尝试次数过多，请稍后再试" },
			{ status: 429, headers: { "Retry-After": String(result.retryAfter) } },
		);
	}
	if (!result.allowed) {
		return NextResponse.json({ error: "用户名或密码错误" }, { status: 401 });
	}

	const token = createSession(username);
	const res = NextResponse.json({ ok: true });
	res.cookies.set(SESSION_COOKIE, token, {
		httpOnly: true,
		sameSite: "lax",
		secure: isSecureRequest(req),
		path: "/",
		maxAge: Math.floor(SESSION_TTL_MS / 1000),
	});
	return res;
}

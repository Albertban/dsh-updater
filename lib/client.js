window.__ModuleLoader__.load({
	id: "dsh-updater",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");
		const { useState, useEffect, useCallback, useRef } = react;
		const el = react.createElement;

		const NS = "dsh-updater";
		const zh = {
			tab: "更新",
			title: "DSH 一键更新",
			repo: "检出目录",
			current: "当前版本",
			status: "状态",
			idle: "空闲",
			updating: "正在更新…",
			refresh: "刷新状态",
			check: "检查更新",
			checking: "检查中…",
			start: "确认并一键升级",
			startHint: "点「检查更新」查看是否有新版本；「确认并一键升级」将执行 git pull → pnpm install → npm run build。升级完成后请重启 dsh web 生效。",
			confirmBig: "确定现在升级 DSH 吗？\n将执行：git pull --ff-only → pnpm install → npm run build。\n完成后需要重启 dsh web 才能生效。",
			latest: "已是最新 ✅",
			haveUpdate: "有新版本可用（落后 {n} 个提交）",
			fetchFailed: "检查失败（网络/代理？）：",
			behind: "落后",
			ahead: "领先",
			remote: "远端版本",
			step: "当前步骤",
			log: "最近输出",
			done: "升级完成 ✅ 请重启 dsh web 使新版本生效。",
			failed: "升级失败（exit {n}），详见下方日志。",
			errFetch: "无法连接宿主服务：",
			startFailed: "启动失败：",
		};
		const en = {
			tab: "Update",
			title: "One-click DSH Update",
			repo: "Checkout",
			current: "Current version",
			status: "Status",
			idle: "Idle",
			updating: "Updating…",
			refresh: "Refresh",
			check: "Check for updates",
			checking: "Checking…",
			start: "Confirm & upgrade",
			startHint: "Click \"Check for updates\" to preview; \"Confirm & upgrade\" runs git pull → pnpm install → npm run build. Restart dsh web afterwards.",
			confirmBig: "Upgrade DSH now?\nRuns: git pull --ff-only → pnpm install → npm run build.\nYou must restart dsh web afterwards.",
			latest: "Up to date ✔",
			haveUpdate: "Update available (behind by {n} commits)",
			fetchFailed: "Check failed (network/proxy?): ",
			behind: "behind",
			ahead: "ahead",
			remote: "Remote version",
			step: "Current step",
			log: "Recent output",
			done: "Upgrade complete ✔ Restart dsh web for it to take effect.",
			failed: "Upgrade failed (exit {n}); see log below.",
			errFetch: "Cannot reach host service: ",
			startFailed: "Failed to start: ",
		};

		const inject = ["slots", "locale"];

		function Label(props) {
			return el("span", { style: { color: "var(--dsw-alias-label-tertiary)", width: "96px", flex: "none", fontSize: "12px" } }, props.children);
		}
		function Value(props) {
			return el("code", { style: { color: "var(--dsw-alias-label-primary)", fontSize: "13px", wordBreak: "break-all" } }, props.children);
		}
		function Button(props) {
			return el("button", {
				type: "button",
				disabled: props.disabled,
				onClick: props.onClick,
				style: {
					appearance: "none",
					cursor: props.disabled ? "default" : "pointer",
					opacity: props.disabled ? 0.55 : 1,
					border: "1px solid var(--dsw-alias-border-l2)",
					background: "var(--dsw-alias-bg-layer-3)",
					color: "var(--dsw-alias-label-primary)",
					borderRadius: "8px",
					padding: "6px 14px",
					fontSize: "13px",
				},
			}, props.children);
		}
		function Row(props) {
			return el("div", { style: { display: "flex", gap: "10px", margin: "6px 0", alignItems: "baseline" } }, props.label, props.children);
		}

		function UpdaterTab(props) {
			const { t } = props;
			const [status, setStatus] = useState(null);
			const [check, setCheck] = useState(null);
			const [job, setJob] = useState(null);
			const [checking, setChecking] = useState(false);
			const [starting, setStarting] = useState(false);
			const [error, setError] = useState("");
			const mounted = useRef(true);
			useEffect(() => () => { mounted.current = false; }, []);

			const refresh = useCallback(async () => {
				setError("");
				try {
					const res = await fetch("/dsh-update/status");
					const data = await res.json();
					if (mounted.current) setStatus(data && data.ok ? data : null);
				} catch (err) {
					if (mounted.current) setError(t("errFetch") + String((err && err.message) || err));
				}
			}, [t]);
			useEffect(() => { refresh(); }, [refresh]);

			const doCheck = useCallback(async () => {
				setChecking(true);
				setError("");
				try {
					const res = await fetch("/dsh-update/check");
					const data = await res.json();
					if (mounted.current) setCheck(data);
				} catch (err) {
					if (mounted.current) setError(t("fetchFailed") + String((err && err.message) || err));
				}
				if (mounted.current) setChecking(false);
			}, [t]);

			const doStart = useCallback(async () => {
				if (!window.confirm(t("confirmBig"))) return;
				setStarting(true);
				setError("");
				setCheck(null);
				try {
					const res = await fetch("/dsh-update/start", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ confirm: true }),
					});
					const data = await res.json();
					if (mounted.current) {
						if (data && data.ok && data.job) setJob(data.job);
						else setError(t("startFailed") + String((data && data.reason) || res.status));
					}
				} catch (err) {
					if (mounted.current) setError(t("startFailed") + String((err && err.message) || err));
				}
				if (mounted.current) setStarting(false);
			}, [t]);

			const pollKey = job ? job.jobId + "/" + job.status : "idle";
			useEffect(() => {
				if (!job || job.status === "done" || job.status === "failed") return;
				const timer = window.setInterval(async () => {
					try {
						const res = await fetch("/dsh-update/poll?job=" + encodeURIComponent(job.jobId));
						const data = await res.json();
						if (mounted.current && data && data.ok && data.job) setJob(data.job);
					} catch { /* transient */ }
				}, 2000);
				return () => window.clearInterval(timer);
			}, [pollKey, job]);

			const running = (job !== null && job.status === "running");
			const done = job !== null && job.status === "done";
			const failed = job !== null && job.status === "failed";

			const body = [];
			if (status) {
				body.push(el(Row, { label: el(Label, null, t("repo")), key: "repo" }, el(Value, null, status.repo)));
				body.push(el(Row, { label: el(Label, null, t("current")), key: "ver" }, el(Value, null, status.version || "(?)")));
			}
			body.push(el(Row, { label: el(Label, null, t("status")), key: "st" },
				el(Value, null,
					running ? t("updating")
						: done ? t("done")
							: failed ? t("failed").replace("{n}", String(job && job.exitCode))
								: t("idle"))));

			if (check) {
				body.push(el(Row, { label: el(Label, null, t("remote")), key: "rm" }, el(Value, null, check.remote || "(unknown)")));
				body.push(el(Row, { label: el(Label, null, t("behind") + " / " + t("ahead")), key: "ba" },
					el(Value, null, String(check.behind) + " / " + String(check.ahead))));
				body.push(el("div", { key: "avail", style: { margin: "6px 0", fontSize: "13px", color: check.updateAvailable ? "var(--dsw-alias-state-warn-primary, #e0a020)" : "var(--dsw-alias-label-tertiary)" } },
					check.updateAvailable ? t("haveUpdate").replace("{n}", String(check.behind)) : t("latest")));
			}
			if (error) {
				body.push(el("p", { key: "err", role: "alert", style: { color: "var(--dsw-alias-label-error, #e5534b)", fontSize: "12px", margin: "8px 0", whiteSpace: "pre-wrap" } }, error));
			}
			if (job && job.status === "running") {
				body.push(el(Row, { label: el(Label, null, t("step")), key: "step" }, el(Value, null, job.currentStep || "…")));
				if (job.tail && job.tail.length) {
					body.push(el("div", { key: "log" },
						el("pre", { style: { whiteSpace: "pre-wrap", maxHeight: "180px", overflow: "auto", fontSize: "11px", lineHeight: "1.45", background: "var(--dsw-alias-bg-module-platform, rgba(0,0,0,0.35))", padding: "8px", borderRadius: "8px", color: "var(--dsw-alias-label-secondary)" } }, job.tail.join("\n"))));
				}
			}
			if (job && job.status === "failed" && job.tail && job.tail.length) {
				body.push(el("div", { key: "logf" },
					el("pre", { style: { whiteSpace: "pre-wrap", maxHeight: "220px", overflow: "auto", fontSize: "11px", lineHeight: "1.45", background: "var(--dsw-alias-bg-module-platform, rgba(0,0,0,0.35))", padding: "8px", borderRadius: "8px", color: "var(--dsw-alias-label-error, #e5534b)" } }, job.tail.join("\n"))));
			}

			const buttons = [];
			buttons.push(el(Button, { key: "r", disabled: running || checking || starting, onClick: refresh }, t("refresh")));
			buttons.push(el(Button, { key: "c", disabled: running || checking || starting, onClick: doCheck }, checking ? t("checking") : t("check")));
			if (!running && !done) {
				buttons.push(el(Button, { key: "s", disabled: checking || starting, onClick: doStart }, starting ? t("updating") : t("start")));
			}

			return el("div", { style: { display: "flex", flexDirection: "column", padding: "8px 0" } },
				el("h3", { style: { margin: "0 0 2px", fontSize: "15px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, t("title")),
				el("p", { style: { margin: "0 0 12px", fontSize: "13px", color: "var(--dsw-alias-label-tertiary)", lineHeight: "1.5", maxWidth: "560px" } }, t("startHint")),
				body,
				el("div", { style: { display: "flex", gap: "8px", marginTop: "14px" } }, buttons));
		}

		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-updater: dictionaries");
			const t = ctx.locale.bind(NS);
			ctx.slots.inject("settings.plugins.tab", () => ctx.slots.register({
				name: "settings.plugins.tab",
				id: "updater",
				order: 30,
				label: () => t("tab"),
				locale: NS,
				inject: () => ({}),
			}, UpdaterTab));
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});